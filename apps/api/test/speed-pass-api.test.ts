import "./support/quiet.ts";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { request, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import { gunzipSync } from "node:zlib";
import { MrPerformanceResponseSchema, MrPerformanceUncomparedResponseSchema } from "@dravya/shared";
import type { Express } from "express";
import { createApp } from "../src/app.ts";
import { createSessions } from "../src/db/session.ts";
import type { Db } from "../src/db/types.ts";
import { PUBLIC_ROUTES } from "../src/http/routes.ts";
import { createFieldHarness, WEB_ORIGIN, type Harness, type Json, type Res } from "./support/field-harness.ts";

/** Counts what the request path sends to the database, so round-trip savings are asserted, not assumed. */
type Counters = { begins: number; gateReads: number; performanceScans: number };

function countingDb(inner: Db, counters: Counters): Db {
  return {
    async connect() {
      const client = await inner.connect();
      return {
        query(text, params) {
          if (text === "BEGIN") counters.begins += 1;
          if (text.includes("SELECT must_change_password FROM public.users")) counters.gateReads += 1;
          if (text.includes("doctor_logs AS (")) counters.performanceScans += 1;
          return client.query(text, params);
        },
        release: (destroy) => client.release(destroy),
      };
    },
  };
}

type Raw = { status: number; headers: IncomingHttpHeaders; body: Buffer };

/** node:http instead of fetch, which would silently inflate the body and hide what went over the wire. */
function rawGet(port: number, path: string, headers: Record<string, string>): Promise<Raw> {
  return new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port, path, headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }));
      res.on("error", reject);
    });
    req.on("error", reject);
    req.end();
  });
}

/** Users with this password are seeded by the field harness. */
const HARNESS_PASSWORD = "FieldApi1234";
const SWEEP_ROLES = ["MR1", "ASM1", "RBM1", "SM", "CEO"] as const;
/** Reachable with a temporary password by design (route registry `allowPendingPasswordChange`). */
const EXEMPT_ROUTES = new Set(["GET /api/auth/me", "POST /api/auth/change-password"]);

describe("P0 speed pass: merged password gate, enriched routes, compare=false, compression", () => {
  let h: Harness;
  let app: Express;
  let server: Server;
  let port: number;
  const counters: Counters = { begins: 0, gateReads: 0, performanceScans: 0 };

  const reset = () => Object.assign(counters, { begins: 0, gateReads: 0, performanceScans: 0 });
  const call = async (who: string, method: string, path: string, body?: unknown): Promise<Res> => {
    const res = await fetch(`http://127.0.0.1:${port}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${h.tokenOf(who)}`,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  const setMustChange = (who: readonly string[], value: boolean) =>
    h.owner("UPDATE public.users SET must_change_password = $2 WHERE id = ANY($1::uuid[])", [who.map(h.uid), value]);
  const blocked = (res: Res, label: string) => {
    assert.equal(res.status, 403, `${label}: ${JSON.stringify(res.body)}`);
    assert.deepEqual(res.body, { error: { code: "PASSWORD_CHANGE_REQUIRED" } }, label);
  };

  before(async () => {
    h = await createFieldHarness();
    const db = countingDb(h.database.db, counters);
    app = createApp({
      sessions: createSessions({ request: db, admin: db }),
      jwt: h.jwt,
      liveHub: h.hub,
      push: h.push,
      email: { mode: "dev_noop", sendWelcomeEmail: async () => ({ sent: false, mode: "dev_noop" }) },
      readiness: { isReady: () => true },
      config: { webOrigin: WEB_ORIGIN, appLoginUrl: `${WEB_ORIGIN}/login` },
      rateLimits: {
        authenticatedPerUser: { limit: 100_000, windowMs: 60_000 },
        syncBatchPerUser: { limit: 100_000, windowMs: 60_000 },
        exportPerUser: { limit: 100_000, windowMs: 60_000 },
      },
    });
    server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
    port = (server.address() as AddressInfo).port;
  });

  after(async () => {
    server?.close();
    await h?.close();
  });

  describe("password gate merged into the route's own transaction", () => {
    it("a normal request opens exactly one transaction, and the gate read rides inside it", async () => {
      for (const path of ["/api/my-territories", "/api/doctors", "/api/messages/threads"]) {
        reset();
        h.ok(await call("MR1", "GET", path));
        assert.equal(counters.begins, 1, `${path}: one transaction, not gate + route`);
        assert.equal(counters.gateReads, 1, `${path}: the flag is still read on every request`);
      }
    });

    it("blocks a temporary-password user with the same 403 on DB routes, invalid input and early exits", async () => {
      await setMustChange(["MR2"], true);
      try {
        for (const path of ["/api/my-territories", "/api/doctors", "/api/messages/threads", `/api/routes?from=${h.today}&to=${h.today}`]) {
          reset();
          blocked(await call("MR2", "GET", path), path);
          assert.equal(counters.begins, 1, `${path}: refused inside the route's own transaction`);
        }
        // These answer before any transaction (validation); the held response is settled by a standalone check.
        blocked(await call("MR2", "GET", "/api/me/performance?period=bogus"), "invalid query");
        blocked(await call("MR2", "POST", "/api/sync/batch", {}), "invalid sync body");
        blocked(await call("MR2", "POST", `/api/messages/threads/${randomUUID()}`, { body: "" }), "invalid message body");
        assert.equal(Number((await h.owner<{ n: number }>("SELECT count(*)::int AS n FROM public.direct_messages"))[0]!.n), 0);

        // The exempt pair still works, so the user can clear the flag and get in.
        assert.equal(h.ok(await call("MR2", "GET", "/api/auth/me")).user.must_change_password, true);
        const changed = h.ok(
          await call("MR2", "POST", "/api/auth/change-password", { current_password: HARNESS_PASSWORD, new_password: "FieldApi5678" }),
        );
        assert.equal(changed.user.must_change_password, false);
        h.ok(await call("MR2", "GET", "/api/my-territories"));
        h.ok(await call("MR2", "GET", "/api/doctors"));
      } finally {
        await setMustChange(["MR2"], false);
      }
    });

    it("a normal user's invalid request keeps its own 400, after a single standalone check", async () => {
      reset();
      h.fails(await call("MR1", "GET", "/api/me/performance?period=bogus"), 400, "VALIDATION_ERROR");
      assert.equal(counters.begins, 1);
    });

    it("the kill-switch still answers 401 before validation, exactly as the standalone gate did", async () => {
      await h.setStatus("MR4", "SUSPENDED");
      try {
        h.fails(await call("MR4", "GET", "/api/my-territories"), 401, "USER_SUSPENDED");
        h.fails(await call("MR4", "GET", "/api/me/performance?period=bogus"), 401, "USER_SUSPENDED");
      } finally {
        await h.setStatus("MR4", "ACTIVE");
      }
    });

    it("every registered protected route refuses a temporary-password user with 403 PASSWORD_CHANGE_REQUIRED", async () => {
      type Layer = { route?: { path: string; methods: Record<string, boolean> } };
      const stack = (app as unknown as { router: { stack: Layer[] } }).router.stack;
      const endpoints = stack.flatMap((layer) =>
        layer.route
          ? Object.keys(layer.route.methods)
              .filter((method) => method !== "_all")
              .map((method) => ({ method: method.toUpperCase(), path: layer.route!.path }))
          : [],
      );
      const gated = endpoints.filter(({ method, path }) => !PUBLIC_ROUTES.has(`${method} ${path}`) && !EXEMPT_ROUTES.has(`${method} ${path}`));
      assert.ok(gated.length > 100, `found ${gated.length} protected routes`);

      const audits = async () => Number((await h.owner<{ n: number }>("SELECT count(*)::int AS n FROM public.pii_access_audit"))[0]!.n);
      const auditsBefore = await audits();
      await setMustChange(SWEEP_ROLES, true);
      try {
        for (const { method, path } of gated) {
          const url = path.replace(/:\w+/g, () => randomUUID());
          const body = method === "GET" || method === "DELETE" ? undefined : {};
          let reached = false;
          for (const who of SWEEP_ROLES) {
            const res = await call(who, method, url, body);
            if (res.status === 403 && (res.body as Json | null)?.error?.code === "FORBIDDEN") continue;
            blocked(res, `${method} ${path} as ${who}`);
            reached = true;
            break;
          }
          assert.ok(reached, `${method} ${path}: no sweep role passes its role gate`);
        }
      } finally {
        await setMustChange(SWEEP_ROLES, false);
      }
      assert.equal(await audits(), auditsBefore, "a refused CEO export never writes an audit row");
    });
  });

  describe("GET /api/routes target enrichment", () => {
    const targetsOf = (body: Json) => (body.items as Json[]).flatMap((plan) => (plan.stops as Json[]).flatMap((stop) => stop.targets as Json[]));

    it("returns micro-area, area and chemist customer status in the same single query, for the MR and the ASM", async () => {
      await h.as("ASM1", (c) => c.query("UPDATE public.chemists SET customer_status = 'EXISTING' WHERE id = $1", [h.ent.Chdnm]));
      const [area] = await h.owner<{ name: string }>("SELECT name FROM public.areas WHERE id = $1", [h.ids.BLR_A1]);

      for (const [who, query] of [["MR1", ""], ["ASM1", `&mrId=${h.uid("MR1")}`]] as const) {
        const targets = targetsOf(h.ok(await call(who, "GET", `/api/routes?from=${h.today}&to=${h.today}${query}`)));
        const byEntity = (id: string) => targets.find((t) => t.doctor_id === id || t.chemist_id === id)!;

        const doctor = byEntity(h.ent.Gon20!);
        assert.equal(doctor.micro_area_name, "Block 1", who);
        assert.equal(doctor.area_name, area!.name, who);
        assert.equal(doctor.customer_status, null, `${who}: doctors have no customer status`);

        const fresh = byEntity(h.ent.Chon!);
        assert.deepEqual([fresh.micro_area_name, fresh.area_name, fresh.customer_status], ["Block 1", area!.name, "NEW"], who);
        assert.equal(byEntity(h.ent.Chdnm!).customer_status, "EXISTING", who);
        assert.ok(targets.every((t) => "micro_area_name" in t && "area_name" in t && "customer_status" in t), who);
      }
    });
  });

  describe("GET /api/me/performance?compare=false", () => {
    it("omitting compare keeps the full comparison payload (three performance scans for today)", async () => {
      reset();
      const full = h.ok(await call("MR1", "GET", "/api/me/performance?period=today"));
      assert.equal(counters.performanceScans, 3);
      assert.equal(MrPerformanceResponseSchema.safeParse(full).success, true);
      assert.notEqual(full.comparison, null);

      const explicit = h.ok(await call("MR1", "GET", "/api/me/performance?period=today&compare=true"));
      assert.deepEqual(explicit, full);
    });

    it("compare=false returns the same today metrics and target with one scan and comparison: null", async () => {
      const full = h.ok(await call("MR1", "GET", "/api/me/performance?period=today"));
      reset();
      const lean = h.ok(await call("MR1", "GET", "/api/me/performance?period=today&compare=false"));
      assert.equal(counters.performanceScans, 1, "the two month-comparison scans are skipped");
      assert.equal(MrPerformanceUncomparedResponseSchema.safeParse(lean).success, true);
      assert.equal(lean.comparison, null);
      assert.deepEqual({ ...lean, comparison: full.comparison }, full);
      assert.equal(MrPerformanceResponseSchema.safeParse(lean).success, false, "opt-in only: the default contract still requires a comparison");

      reset();
      const month = h.ok(await call("MR1", "GET", "/api/me/performance?period=month&compare=false"));
      assert.equal(counters.performanceScans, 1);
      assert.equal(month.comparison, null);

      h.fails(await call("MR1", "GET", "/api/me/performance?period=today&compare=no"), 400, "VALIDATION_ERROR");
    });
  });

  describe("HTTP compression", () => {
    const auth = (who: string) => ({ authorization: `Bearer ${h.tokenOf(who)}` });

    it("gzips large JSON when asked, keeps it identical when not, and still honors ETag / 304", async () => {
      const plain = await rawGet(port, "/api/doctors", auth("MR1"));
      assert.equal(plain.status, 200);
      assert.equal(plain.headers["content-encoding"], undefined);
      assert.ok(plain.body.length > 1024, `payload is ${plain.body.length} bytes`);

      const gzipped = await rawGet(port, "/api/doctors", { ...auth("MR1"), "accept-encoding": "gzip" });
      assert.equal(gzipped.status, 200);
      assert.equal(gzipped.headers["content-encoding"], "gzip");
      assert.match(String(gzipped.headers.vary), /Accept-Encoding/i);
      assert.ok(gzipped.body.length < plain.body.length / 2, `${gzipped.body.length} vs ${plain.body.length} bytes`);
      assert.deepEqual(JSON.parse(gunzipSync(gzipped.body).toString("utf8")), JSON.parse(plain.body.toString("utf8")));

      const etag = gzipped.headers.etag;
      assert.ok(etag, "Express still tags the JSON body");
      const revalidated = await rawGet(port, "/api/doctors", { ...auth("MR1"), "accept-encoding": "gzip", "if-none-match": etag });
      assert.equal(revalidated.status, 304);
      assert.equal(revalidated.body.length, 0);
    });

    it("leaves tiny responses and streamed CSV exports uncompressed", async () => {
      const tiny = await rawGet(port, "/health", { "accept-encoding": "gzip" });
      assert.equal(tiny.headers["content-encoding"], undefined);

      const csv = await rawGet(port, "/api/exports/entities", { ...auth("CEO"), "accept-encoding": "gzip" });
      assert.equal(csv.status, 200);
      assert.equal(csv.headers["content-type"], "text/csv; charset=utf-8");
      assert.equal(csv.headers["content-encoding"], undefined);
      const text = csv.body.toString("utf8");
      assert.ok(text.startsWith("\uFEFFentity_type,code,name"), text.slice(0, 40));
      assert.ok(text.split("\r\n").length > 10);
    });
  });
});

import "./support/quiet.ts";
import assert from "node:assert/strict";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { after, before, describe, it } from "node:test";
import {
  CreateUserResponseSchema,
  ListUsersResponseSchema,
  LoginResponseSchema,
  MeResponseSchema,
  NewPasswordSchema,
  type Role,
  type SafeUser,
} from "@dravya/shared";
import express from "express";
import { createApp, type AppDeps } from "../src/app.ts";
import { createJwtService } from "../src/auth/jwt.ts";
import { generateTemporaryPassword, hashPassword, verifyPassword } from "../src/auth/password.ts";
import { bootCheck, EXPECTED_PUBLIC_TABLES } from "../src/db/boot-check.ts";
import { createSessions } from "../src/db/session.ts";
import { assertAllRoutesRegistered } from "../src/http/routes.ts";
import { logger } from "../src/logger.ts";
import { createEmailService, type EmailService, type WelcomeEmail } from "../src/services/email.ts";
import { createTestDatabase, type TestDatabase } from "./support/pglite.ts";

const JWT_SECRET = "t".repeat(64);
const CEO = { email: "ceo@dravya.test", password: "CeoPassw0rd!2026", phone: "+919800000001" };

type Response = { status: number; body: unknown };
type Client = (method: string, path: string, opts?: { token?: string; body?: unknown; headers?: Record<string, string> }) => Promise<Response>;

const errorCode = (res: Response) => (res.body as { error?: { code?: string } } | null)?.error?.code;

/** Recording email service; `failing` simulates a provider that is down. */
function recordingEmail(): EmailService & { sent: WelcomeEmail[] } {
  const sent: WelcomeEmail[] = [];
  return {
    mode: "dev_noop",
    sent,
    async sendWelcomeEmail(message) {
      sent.push(message);
      return { sent: false, mode: "dev_noop" };
    },
  };
}

async function startServer(deps: AppDeps): Promise<{ server: Server; call: Client }> {
  const server = createApp(deps).listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  const call: Client = async (method, path, opts = {}) => {
    const res = await fetch(`http://127.0.0.1:${port}${path}`, {
      method,
      headers: {
        ...(opts.body === undefined ? {} : { "content-type": "application/json" }),
        ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}),
        ...opts.headers,
      },
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    });
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  return { server, call };
}

describe("auth, kill-switch and 5-tier user management (PGlite)", () => {
  let database: TestDatabase;
  let server: Server;
  let call: Client;
  let email: ReturnType<typeof recordingEmail>;
  let deps: AppDeps;
  let ceoId: string;
  let ceoToken: string;

  type Member = { user: SafeUser; token: string; password: string };

  const login = async (identifier: string, password: string) => {
    const res = await call("POST", "/api/auth/login", { body: { identifier, password } });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    return LoginResponseSchema.parse(res.body);
  };

  /** Creates a user as `creatorToken`, signs in with the temporary password, and sets a real one. */
  const onboard = async (creatorToken: string, fullName: string, emailAddress: string, phone: string): Promise<Member> => {
    const created = await call("POST", "/api/users", {
      token: creatorToken,
      body: { full_name: fullName, email: emailAddress, phone },
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const { user, temporary_password } = CreateUserResponseSchema.parse(created.body);
    const session = await login(user.employee_code ?? user.email, temporary_password);
    const password = `${fullName.replace(/\W/g, "")}Pass123`;
    const changed = await call("POST", "/api/auth/change-password", {
      token: session.token,
      body: { current_password: temporary_password, new_password: password },
    });
    assert.equal(changed.status, 200, JSON.stringify(changed.body));
    return { user, token: session.token, password };
  };

  const setStatus = (token: string, id: string, status: string) =>
    call("PATCH", `/api/users/${id}/status`, { token, body: { status } });

  before(async () => {
    database = await createTestDatabase();
    const sessions = createSessions({ request: database.db, admin: database.db });
    email = recordingEmail();
    deps = {
      sessions,
      jwt: createJwtService(JWT_SECRET),
      email,
      readiness: { isReady: () => true },
      config: { webOrigin: "http://localhost:3000", appLoginUrl: "http://localhost:3000/login" },
      rateLimits: { loginPerIp: { limit: 1000, windowMs: 60_000 }, loginPerIdentifier: { limit: 1000, windowMs: 60_000 } },
    };
    ({ server, call } = await startServer(deps));

    // Same statement seed:ceo runs, through the same app_admin session wrapper.
    const passwordHash = await hashPassword(CEO.password);
    ceoId = await sessions.withAdminSession(async (client) => {
      const { rows } = await client.query<{ id: string }>(
        `INSERT INTO public.users (full_name, email, phone, role, manager_id, password_hash, must_change_password)
         VALUES ('Test CEO', $1, $2, 'CEO', NULL, $3, false)
         ON CONFLICT (role) WHERE role = 'CEO' DO NOTHING
         RETURNING id`,
        [CEO.email, CEO.phone, passwordHash],
      );
      return rows[0]!.id;
    });
  });

  after(async () => {
    server?.close();
    await database?.close();
  });

  describe("boot check and schema", () => {
    it("passes on a freshly migrated database (36 tables, forced RLS, closed API roles)", async () => {
      assert.equal(EXPECTED_PUBLIC_TABLES.length, 36);
      await bootCheck({ db: database.db });
    });

    it("fails closed when a table loses FORCE ROW LEVEL SECURITY", async () => {
      await database.pg.exec("ALTER TABLE public.system_settings NO FORCE ROW LEVEL SECURITY");
      try {
        await assert.rejects(bootCheck({ db: database.db }), /RLS not enabled \+ forced on: system_settings/);
      } finally {
        await database.pg.exec("ALTER TABLE public.system_settings FORCE ROW LEVEL SECURITY");
      }
    });

    it("fails closed when TLS is not verified 1.3", async () => {
      await assert.rejects(
        bootCheck({ db: database.db, probeTls: async () => ({ encrypted: true, authorized: true, protocol: "TLSv1.2" }) }),
        /not verified TLS 1.3/,
      );
    });

    it("allows exactly one CEO", async () => {
      await assert.rejects(
        database.pg.query(
          `INSERT INTO public.users (full_name, email, phone, role, password_hash)
           VALUES ('Second CEO', 'ceo2@dravya.test', '+919800000002', 'CEO', $1)`,
          [await hashPassword("AnotherPass123")],
        ),
        /users_single_ceo_key/,
      );
    });

    it("GET /api/health confirms server and database", async () => {
      const res = await call("GET", "/api/health");
      assert.equal(res.status, 200);
      assert.deepEqual(res.body, { status: "ok", database: "ok" });
    });
  });

  describe("login", () => {
    it("logs the CEO in by email (case-insensitive) without leaking the hash", async () => {
      const session = await login(CEO.email.toUpperCase(), CEO.password);
      ceoToken = session.token;
      assert.equal(session.user.id, ceoId);
      assert.equal(session.user.role, "CEO");
      assert.equal(session.user.employee_code, null);
      assert.equal(session.user.must_change_password, false);
      assert.ok(!JSON.stringify(session).includes("scrypt$"));
      const days = (Date.parse(session.expires_at) - Date.now()) / 86_400_000;
      assert.ok(days > 6.99 && days <= 7, `token lifetime ${days} days`);
    });

    it("rejects a wrong password and an unknown identifier with the same 401", async () => {
      const wrong = await call("POST", "/api/auth/login", { body: { identifier: CEO.email, password: "nope-nope-1" } });
      const unknown = await call("POST", "/api/auth/login", { body: { identifier: "ghost@dravya.test", password: "x1" } });
      const badCode = await call("POST", "/api/auth/login", { body: { identifier: "DHC26MRZ000", password: "x1" } });
      for (const res of [wrong, unknown, badCode]) {
        assert.equal(res.status, 401);
        assert.equal(errorCode(res), "INVALID_CREDENTIALS");
      }
    });

    it("rejects unknown body keys (strict schema)", async () => {
      const res = await call("POST", "/api/auth/login", {
        body: { identifier: CEO.email, password: CEO.password, role: "CEO" },
      });
      assert.equal(res.status, 400);
      assert.equal(errorCode(res), "VALIDATION_ERROR");
    });
  });

  describe("5-tier creation, temporary passwords and suspension", () => {
    let sm: Member;
    let rbm: Member;
    let asm1: Member;
    let asm2: Member;
    let mr1: Member;
    let mr2: Member;

    it("CEO creates a Senior Manager with a trigger-assigned code and a one-time temporary password", async () => {
      const res = await call("POST", "/api/users", {
        token: ceoToken,
        body: { full_name: "Sita Manager", email: "Sita@Dravya.test", phone: "098765 43210" },
      });
      assert.equal(res.status, 201, JSON.stringify(res.body));
      const created = CreateUserResponseSchema.parse(res.body);
      assert.equal(created.user.role, "SENIOR_MANAGER");
      assert.match(created.user.employee_code ?? "", /^DHC\d{2}SMA001$/);
      assert.equal(created.user.manager_id, ceoId);
      assert.equal(created.user.email, "sita@dravya.test");
      assert.equal(created.user.phone, "+919876543210");
      assert.equal(created.user.must_change_password, true);
      assert.ok(NewPasswordSchema.safeParse(created.temporary_password).success);
      assert.deepEqual(created.email_delivery, { sent: false, mode: "dev_noop" });

      const message = email.sent.at(-1);
      assert.equal(message?.to, "sita@dravya.test");
      assert.equal(message?.temporaryPassword, created.temporary_password);
      assert.equal(message?.employeeCode, created.user.employee_code);

      // The temporary password works by employee code, but only /me and change-password are reachable.
      const session = await login(created.user.employee_code!, created.temporary_password);
      assert.equal(session.user.must_change_password, true);

      for (const [method, path] of [
        ["GET", "/api/users"],
        ["POST", "/api/users"],
      ] as const) {
        const blocked = await call(method, path, {
          token: session.token,
          body: method === "POST" ? { full_name: "X Y", email: "x@dravya.test", phone: "9876500000" } : undefined,
        });
        assert.equal(blocked.status, 403, `${method} ${path}`);
        assert.equal(errorCode(blocked), "PASSWORD_CHANGE_REQUIRED");
      }
      const me = await call("GET", "/api/auth/me", { token: session.token });
      assert.equal(me.status, 200);
      assert.equal(MeResponseSchema.parse(me.body).user.must_change_password, true);

      const wrongCurrent = await call("POST", "/api/auth/change-password", {
        token: session.token,
        body: { current_password: "not-the-temp-1", new_password: "SitaPass123" },
      });
      assert.equal(wrongCurrent.status, 403);
      assert.equal(errorCode(wrongCurrent), "INVALID_CURRENT_PASSWORD");

      const weak = await call("POST", "/api/auth/change-password", {
        token: session.token,
        body: { current_password: created.temporary_password, new_password: "onlyletters" },
      });
      assert.equal(weak.status, 400);

      const changed = await call("POST", "/api/auth/change-password", {
        token: session.token,
        body: { current_password: created.temporary_password, new_password: "SitaPass123" },
      });
      assert.equal(changed.status, 200);

      const unblocked = await call("GET", "/api/users", { token: session.token });
      assert.equal(unblocked.status, 200);
      assert.equal((await call("POST", "/api/auth/login", { body: { identifier: created.user.email, password: created.temporary_password } })).status, 401);

      sm = { user: created.user, token: session.token, password: "SitaPass123" };
    });

    it("SM → RBM → ASM → MR, each tier creating only the next one", async () => {
      rbm = await onboard(sm.token, "Ravi RBM", "ravi@dravya.test", "9876500001");
      asm1 = await onboard(rbm.token, "Asha ASM", "asha@dravya.test", "9876500002");
      asm2 = await onboard(rbm.token, "Arun ASM", "arun@dravya.test", "9876500003");
      mr1 = await onboard(asm1.token, "Meena MR", "meena@dravya.test", "9876500004");
      mr2 = await onboard(asm2.token, "Mohan MR", "mohan@dravya.test", "9876500005");

      assert.deepEqual(
        [rbm, asm1, asm2, mr1, mr2].map((m) => [m.user.role, m.user.manager_id]),
        [
          ["RBM", sm.user.id],
          ["ASM", rbm.user.id],
          ["ASM", rbm.user.id],
          ["MR", asm1.user.id],
          ["MR", asm2.user.id],
        ],
      );
      assert.match(rbm.user.employee_code ?? "", /^DHC\d{2}RBMA001$/);
      assert.match(asm1.user.employee_code ?? "", /^DHC\d{2}ASMA001$/);
      assert.match(mr1.user.employee_code ?? "", /^DHC\d{2}MRA001$/);
      assert.match(mr2.user.employee_code ?? "", /^DHC\d{2}MRA002$/);

      // Login by employee code is case-insensitive (DHC26MRA001 / dhc26mra001).
      const byCode = await login(mr1.user.employee_code!.toLowerCase(), mr1.password);
      assert.equal(byCode.user.id, mr1.user.id);
      mr1.token = byCode.token;
    });

    it("blocks tier jumps: no role in the body, MR creates nobody, duplicate emails conflict", async () => {
      const jump = await call("POST", "/api/users", {
        token: asm1.token,
        body: { full_name: "Sneaky RBM", email: "sneaky@dravya.test", phone: "9876500009", role: "RBM" },
      });
      assert.equal(jump.status, 400, "role is not an accepted field");
      assert.equal(errorCode(jump), "VALIDATION_ERROR");

      const byMr = await call("POST", "/api/users", {
        token: mr1.token,
        body: { full_name: "Nobody", email: "nobody@dravya.test", phone: "9876500010" },
      });
      assert.equal(byMr.status, 403);
      assert.equal(errorCode(byMr), "FORBIDDEN");

      const duplicate = await call("POST", "/api/users", {
        token: asm1.token,
        body: { full_name: "Meena Again", email: "MEENA@dravya.test", phone: "9876500011" },
      });
      assert.equal(duplicate.status, 409);
      assert.equal(errorCode(duplicate), "EMAIL_ALREADY_EXISTS");
    });

    it("GET /api/users is RLS-scoped, paginated, searchable, and never exposes secrets", async () => {
      const res = await call("GET", "/api/users?limit=100", { token: asm1.token });
      assert.equal(res.status, 200);
      const page = ListUsersResponseSchema.parse(res.body);
      const visible = new Set(page.items.map((u) => u.id));
      for (const m of [asm1, mr1, rbm, sm]) assert.ok(visible.has(m.user.id), `${m.user.full_name} visible`);
      assert.ok(visible.has(ceoId), "management chain is visible");
      for (const m of [asm2, mr2]) assert.ok(!visible.has(m.user.id), `${m.user.full_name} hidden`);
      assert.ok(!/password_hash|push_token|scrypt\$/.test(JSON.stringify(res.body)));

      const first = ListUsersResponseSchema.parse((await call("GET", "/api/users?limit=2", { token: ceoToken })).body);
      assert.equal(first.items.length, 2);
      assert.ok(first.next_cursor);
      const second = ListUsersResponseSchema.parse(
        (await call("GET", `/api/users?limit=2&cursor=${first.next_cursor}`, { token: ceoToken })).body,
      );
      assert.ok(second.items.every((u) => u.id > first.next_cursor!));

      const search = ListUsersResponseSchema.parse((await call("GET", "/api/users?search=meena", { token: ceoToken })).body);
      assert.deepEqual(search.items.map((u) => u.id), [mr1.user.id]);

      const wildcard = ListUsersResponseSchema.parse((await call("GET", "/api/users?search=%25", { token: ceoToken })).body);
      assert.equal(wildcard.items.length, 0, "% is matched literally");

      assert.equal((await call("GET", "/api/users?limit=101", { token: ceoToken })).status, 400);
    });

    it("only the direct manager or the CEO may change status; never self, never the CEO", async () => {
      const cases: Array<[string, Member | null, string, number, string]> = [
        ["ASM cannot suspend another ASM's MR", asm2, mr1.user.id, 403, "NOT_DIRECT_MANAGER"],
        ["RBM cannot suspend an MR directly", rbm, mr1.user.id, 403, "NOT_DIRECT_MANAGER"],
        ["ASM cannot suspend themselves", asm1, asm1.user.id, 403, "CANNOT_MODIFY_SELF"],
        ["SM cannot touch the CEO", sm, ceoId, 403, "NOT_DIRECT_MANAGER"],
        ["CEO cannot suspend themselves", null, ceoId, 403, "CANNOT_MODIFY_SELF"],
        ["unknown ids look the same as foreign ones", asm1, "00000000-0000-4000-8000-000000000000", 403, "NOT_DIRECT_MANAGER"],
      ];
      for (const [label, caller, target, status, code] of cases) {
        const res = await setStatus(caller?.token ?? ceoToken, target, "SUSPENDED");
        assert.equal(res.status, status, label);
        assert.equal(errorCode(res), code, label);
      }

      const byMr = await setStatus(mr1.token, mr2.user.id, "SUSPENDED");
      assert.equal(byMr.status, 403);
      assert.equal((await setStatus(asm1.token, mr1.user.id, "ON_LEAVE")).status, 400);
    });

    it("instant kill-switch: a suspended MR's valid 7-day JWT is refused on the very next request", async () => {
      assert.equal((await call("GET", "/api/auth/me", { token: mr1.token })).status, 200);

      const suspended = await setStatus(asm1.token, mr1.user.id, "SUSPENDED");
      assert.equal(suspended.status, 200, JSON.stringify(suspended.body));

      for (const path of ["/api/auth/me", "/api/users"]) {
        const res = await call("GET", path, { token: mr1.token });
        assert.equal(res.status, 401, path);
        assert.equal(errorCode(res), "USER_SUSPENDED", path);
      }
      const relogin = await call("POST", "/api/auth/login", { body: { identifier: mr1.user.email, password: mr1.password } });
      assert.equal(relogin.status, 403);
      assert.equal(errorCode(relogin), "USER_SUSPENDED");

      const reactivated = await setStatus(asm1.token, mr1.user.id, "ACTIVE");
      assert.equal(reactivated.status, 200);
      assert.equal((await call("GET", "/api/auth/me", { token: mr1.token })).status, 200);
    });

    it("CEO override suspends any MR / ASM / RBM / SM, and suspended managers lose their powers", async () => {
      for (const m of [mr2, asm2, rbm, sm]) {
        const res = await setStatus(ceoToken, m.user.id, "SUSPENDED");
        assert.equal(res.status, 200, m.user.full_name);
        assert.equal((res.body as { user: SafeUser }).user.status, "SUSPENDED");
      }

      const suspendedAsmCreates = await call("POST", "/api/users", {
        token: asm2.token,
        body: { full_name: "Late Hire", email: "late@dravya.test", phone: "9876500012" },
      });
      assert.equal(suspendedAsmCreates.status, 401);
      assert.equal(errorCode(suspendedAsmCreates), "USER_SUSPENDED");

      const smMe = await call("GET", "/api/auth/me", { token: sm.token });
      assert.equal(errorCode(smMe), "USER_SUSPENDED");
    });

    it("EXITED is final and reported as USER_EXITED", async () => {
      assert.equal((await setStatus(ceoToken, mr2.user.id, "EXITED")).status, 200);
      const me = await call("GET", "/api/auth/me", { token: mr2.token });
      assert.equal(me.status, 401);
      assert.equal(errorCode(me), "USER_EXITED");
      const back = await setStatus(ceoToken, mr2.user.id, "ACTIVE");
      assert.equal(back.status, 409);
      assert.equal(errorCode(back), "USER_ALREADY_EXITED");
    });

    it("a token whose role no longer matches the database is refused (ROLE_MISMATCH)", async () => {
      const forged = createJwtService(JWT_SECRET).sign({ userId: mr1.user.id, role: "ASM" satisfies Role });
      const res = await call("GET", "/api/auth/me", { token: forged.token });
      assert.equal(res.status, 401);
      assert.equal(errorCode(res), "ROLE_MISMATCH");
    });
  });

  describe("database privileges", () => {
    it("app_request (and the other non-admin roles) cannot read password_hash", async () => {
      for (const enter of [
        `SELECT app.begin_session('${ceoId}', 'CEO')`,
        "SET LOCAL ROLE app_reporting",
        "SET LOCAL ROLE app_import_matcher",
      ]) {
        const client = await database.db.connect();
        try {
          await client.query("BEGIN");
          await client.query(enter);
          await assert.rejects(client.query("SELECT password_hash FROM public.users"), /permission denied/, enter);
        } finally {
          await client.query("ROLLBACK");
          client.release();
        }
      }
    });

    it("app_request still reads its own safe profile including must_change_password", async () => {
      const client = await database.db.connect();
      try {
        await client.query("BEGIN");
        await client.query("SELECT app.begin_session($1, 'CEO')", [ceoId]);
        const { rows } = await client.query<{ must_change_password: boolean }>(
          "SELECT must_change_password FROM public.users WHERE id = $1",
          [ceoId],
        );
        assert.equal(rows[0]?.must_change_password, false);
      } finally {
        await client.query("ROLLBACK");
        client.release();
      }
    });
  });

  describe("tokens", () => {
    it("rejects tampered, unsigned, foreign-issuer and expired tokens", async () => {
      const jwt = createJwtService(JWT_SECRET);
      const { token } = jwt.sign({ userId: ceoId, role: "CEO" });
      const [h, p, s] = token.split(".") as [string, string, string];
      const swap = (claims: object) => Buffer.from(JSON.stringify(claims)).toString("base64url");
      const claims = JSON.parse(Buffer.from(p, "base64url").toString()) as Record<string, unknown>;

      const attempts = {
        tampered: `${h}.${swap({ ...claims, role: "CEO", sub: "00000000-0000-4000-8000-000000000001" })}.${s}`,
        algNone: `${swap({ alg: "none", typ: "JWT" })}.${p}.`,
        otherSecret: createJwtService("x".repeat(64)).sign({ userId: ceoId, role: "CEO" }).token,
        garbage: "not-a-token",
      };
      for (const [label, bad] of Object.entries(attempts)) {
        const res = await call("GET", "/api/auth/me", { token: bad });
        assert.equal(res.status, 401, label);
        assert.equal(errorCode(res), "UNAUTHORIZED", label);
      }

      const eightDaysAgo = Date.now() - 8 * 86_400_000;
      const expired = createJwtService(JWT_SECRET, () => eightDaysAgo).sign({ userId: ceoId, role: "CEO" }).token;
      const res = await call("GET", "/api/auth/me", { token: expired });
      assert.equal(res.status, 401);
      assert.equal(errorCode(res), "TOKEN_EXPIRED");

      const queryToken = await call("GET", `/api/auth/me?access_token=${token}`);
      assert.equal(queryToken.status, 401, "tokens in the query string are ignored");
    });

    it("logout returns ok, and enforces Origin when a cookie is present", async () => {
      assert.deepEqual((await call("POST", "/api/auth/logout")).body, { ok: true });
      const csrf = await call("POST", "/api/auth/logout", { headers: { cookie: "rt=x", origin: "https://evil.example" } });
      assert.equal(csrf.status, 403);
      const web = await call("POST", "/api/auth/logout", { headers: { cookie: "rt=x", origin: "http://localhost:3000" } });
      assert.equal(web.status, 200);
    });
  });

  describe("hardening", () => {
    it("rate-limits failed logins per IP (429 after the limit)", async () => {
      const limited = await startServer({
        ...deps,
        rateLimits: { loginPerIp: { limit: 3, windowMs: 60_000 } },
      });
      try {
        const statuses: number[] = [];
        for (let i = 0; i < 4; i += 1) {
          statuses.push(
            (await limited.call("POST", "/api/auth/login", { body: { identifier: `x${i}@dravya.test`, password: "bad1" } })).status,
          );
        }
        assert.deepEqual(statuses, [401, 401, 401, 429]);
      } finally {
        limited.server.close();
      }
    });

    it("user creation succeeds and reports sent=false when the email provider is unreachable", async () => {
      const smtpDown = createEmailService(
        { from: "Dravya <no-reply@dravya.test>", smtp: { host: "127.0.0.1", port: 1, secure: false } },
        logger,
      );
      const app = await startServer({ ...deps, email: smtpDown });
      try {
        const res = await app.call("POST", "/api/users", {
          token: ceoToken,
          body: { full_name: "Mail Down", email: "maildown@dravya.test", phone: "9876500020" },
        });
        assert.equal(res.status, 201, JSON.stringify(res.body));
        assert.deepEqual(CreateUserResponseSchema.parse(res.body).email_delivery, { sent: false, mode: "smtp" });
      } finally {
        app.server.close();
      }
    });

    it("refuses to start when a route is mounted outside the role allow-list", () => {
      const app = express();
      app.get("/api/sneaky", (_req, res) => void res.json({}));
      assert.throws(() => assertAllRoutesRegistered(app), /outside the role allow-list: \/api\/sneaky/);
    });

    it("temporary passwords are strong and unambiguous; hashes verify and resist tampering", async () => {
      for (let i = 0; i < 200; i += 1) {
        const pw = generateTemporaryPassword();
        assert.equal(pw.length, 14);
        assert.ok(!/[0O1lIio]/.test(pw), pw);
        assert.ok(NewPasswordSchema.safeParse(pw).success, pw);
      }
      const hash = await hashPassword("Correct horse 9");
      assert.ok(await verifyPassword("Correct horse 9", hash));
      assert.ok(!(await verifyPassword("Correct horse 8", hash)));
      assert.ok(!(await verifyPassword("Correct horse 9", hash.replace("scrypt$32768$", "scrypt$1073741824$"))));
      assert.ok(!(await verifyPassword("Correct horse 9", "plaintext")));
    });
  });
});

import "./support/quiet.ts";
import assert from "node:assert/strict";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { after, before, describe, it } from "node:test";
import {
  CreateUserResponseSchema,
  ErasureResponseSchema,
  ListUsersResponseSchema,
  LoginResponseSchema,
  MeResponseSchema,
  NewPasswordSchema,
  RefreshTokenResponseSchema,
  type Role,
  type SafeUser,
} from "@dravya/shared";
import express from "express";
import { createApp, type AppDeps } from "../src/app.ts";
import { createJwtService } from "../src/auth/jwt.ts";
import { hashRefreshToken } from "../src/auth/refresh-tokens.ts";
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
    assert.ok(temporary_password, "email was not delivered, so the one-time password is returned");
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
    it("passes on a freshly migrated database (37 tables, forced RLS, closed API roles)", async () => {
      assert.equal(EXPECTED_PUBLIC_TABLES.length, 37);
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

    it("GET /health is liveness, GET /ready confirms the database, and /api/health no longer exists", async () => {
      assert.deepEqual((await call("GET", "/health")).body, { status: "ok" });
      const ready = await call("GET", "/ready");
      assert.equal(ready.status, 200);
      assert.deepEqual(ready.body, { status: "ok", database: "ok" });
      assert.equal((await call("GET", "/api/health")).status, 404, "removed");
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
      const minutes = (Date.parse(session.expires_at) - Date.now()) / 60_000;
      assert.ok(minutes > 14.9 && minutes <= 15, `access token lifetime ${minutes} minutes`);
      assert.ok(session.refresh_token, "mobile (no Origin) receives the refresh token in the body");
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

  describe("rotating refresh tokens (H2)", () => {
    const WEB_ORIGIN = "http://localhost:3000";

    /** Like `call`, but exposes response headers (Set-Cookie) and sends raw header values. */
    const raw = async (path: string, init: { body?: unknown; headers?: Record<string, string> } = {}) => {
      const { port } = server.address() as AddressInfo;
      const res = await fetch(`http://127.0.0.1:${port}${path}`, {
        method: "POST",
        headers: { "content-type": "application/json", ...init.headers },
        body: JSON.stringify(init.body ?? {}),
      });
      return { status: res.status, body: (await res.json().catch(() => null)) as Record<string, unknown> | null, cookies: res.headers.getSetCookie() };
    };
    const cookieValue = (cookies: string[]) => cookies.find((c) => c.startsWith("dravya_refresh="))?.split(";")[0] ?? "";

    const mobileLogin = async () => {
      const session = await login(CEO.email, CEO.password);
      assert.ok(session.refresh_token);
      return session.refresh_token;
    };
    const refresh = (refreshToken: string) => call("POST", "/api/auth/refresh", { body: { refresh_token: refreshToken } });

    it("mobile: each refresh token works once and returns a fresh access + refresh pair", async () => {
      const first = await mobileLogin();
      const res = await refresh(first);
      assert.equal(res.status, 200, JSON.stringify(res.body));
      const rotated = RefreshTokenResponseSchema.parse(res.body);
      assert.ok(rotated.refresh_token && rotated.refresh_token !== first);
      assert.equal((await call("GET", "/api/auth/me", { token: rotated.token })).status, 200);
      assert.ok(!JSON.stringify(rotated).includes("scrypt$"));
    });

    it("reuse of an already-rotated token revokes the entire family (thief and victim both lose access)", async () => {
      const first = await mobileLogin();
      const second = RefreshTokenResponseSchema.parse((await refresh(first)).body).refresh_token!;
      const third = RefreshTokenResponseSchema.parse((await refresh(second)).body).refresh_token!;

      const replay = await refresh(first);
      assert.equal(replay.status, 401);
      assert.equal(errorCode(replay), "UNAUTHORIZED");

      // The legitimate holder's newest token died with the family.
      assert.equal((await refresh(third)).status, 401);
      const { rows } = await database.pg.query<{ live: number }>(
        `SELECT count(*)::int AS live FROM public.refresh_tokens rt
         WHERE rt.revoked_at IS NULL AND rt.family_id = (SELECT family_id FROM public.refresh_tokens WHERE token_hash = $1)`,
        [hashRefreshToken(first)],
      );
      assert.equal(rows[0]?.live, 0);

      // A different login (another family) is untouched.
      assert.equal((await refresh(await mobileLogin())).status, 200);
    });

    it("stores only a SHA-256 of the token, never the token itself", async () => {
      const token = await mobileLogin();
      const { rows } = await database.pg.query<{ token_hash: string }>("SELECT token_hash FROM public.refresh_tokens");
      assert.ok(rows.length > 0);
      assert.ok(rows.every((r) => r.token_hash !== token && /^[0-9a-f]{64}$/.test(r.token_hash)));
    });

    it("logout revokes the family; unknown tokens are a silent 200", async () => {
      const token = await mobileLogin();
      const out = await call("POST", "/api/auth/logout", { body: { refresh_token: token } });
      assert.deepEqual(out.body, { ok: true });
      assert.equal((await refresh(token)).status, 401);
      assert.equal((await call("POST", "/api/auth/logout", { body: { refresh_token: "n".repeat(43) } })).status, 200);
    });

    it("rejects a missing, garbage, oversized or extra-key refresh request", async () => {
      assert.equal((await call("POST", "/api/auth/refresh", { body: {} })).status, 401);
      assert.equal((await refresh("n".repeat(43))).status, 401, "well-formed but unknown");
      assert.equal((await refresh("garbage-token")).status, 400, "malformed");
      assert.equal((await refresh("x".repeat(500))).status, 400, "oversized");
      const extra = await call("POST", "/api/auth/refresh", { body: { refresh_token: "a".repeat(43), role: "CEO" } });
      assert.equal(extra.status, 400);
    });

    it("web: the refresh token is an HttpOnly; Secure; SameSite=Lax cookie, never in the body, and Origin is enforced", async () => {
      const loggedIn = await raw("/api/auth/login", { body: { identifier: CEO.email, password: CEO.password }, headers: { origin: WEB_ORIGIN } });
      assert.equal(loggedIn.status, 200);
      assert.equal(loggedIn.body?.refresh_token, undefined, "web never receives the refresh token in JSON");
      const setCookie = loggedIn.cookies.find((c) => c.startsWith("dravya_refresh="))!;
      assert.ok(setCookie, "cookie issued");
      for (const attr of ["HttpOnly", "Secure", "SameSite=Lax", "Path=/api/auth"]) assert.ok(setCookie.includes(attr), `${attr} in ${setCookie}`);
      const cookie = cookieValue(loggedIn.cookies);

      const evil = await raw("/api/auth/refresh", { headers: { cookie, origin: "https://evil.example" } });
      assert.equal(evil.status, 403);
      const noOrigin = await raw("/api/auth/refresh", { headers: { cookie } });
      assert.equal(noOrigin.status, 403);

      const ok = await raw("/api/auth/refresh", { headers: { cookie, origin: WEB_ORIGIN } });
      assert.equal(ok.status, 200);
      assert.equal(ok.body?.refresh_token, undefined);
      assert.equal(typeof ok.body?.token, "string");
      const rotatedCookie = cookieValue(ok.cookies);
      assert.ok(rotatedCookie && rotatedCookie !== cookie, "cookie rotated");

      const replay = await raw("/api/auth/refresh", { headers: { cookie, origin: WEB_ORIGIN } });
      assert.equal(replay.status, 401, "replaying the old cookie is reuse");
      const afterTheft = await raw("/api/auth/refresh", { headers: { cookie: rotatedCookie, origin: WEB_ORIGIN } });
      assert.equal(afterTheft.status, 401, "family revoked");
    });

    it("is IP rate-limited independently of login", async () => {
      const limited = await startServer({ ...deps, rateLimits: { ...deps.rateLimits, refreshPerIp: { limit: 2, windowMs: 60_000 } } });
      try {
        const statuses: number[] = [];
        for (let i = 0; i < 3; i += 1) {
          statuses.push((await limited.call("POST", "/api/auth/refresh", { body: { refresh_token: "a".repeat(43) } })).status);
        }
        assert.deepEqual(statuses, [401, 401, 429]);
      } finally {
        limited.server.close();
      }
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
      const temporary = created.temporary_password;
      assert.ok(temporary, "email not delivered, so the one-time password is returned");
      assert.ok(NewPasswordSchema.safeParse(temporary).success);
      assert.deepEqual(created.email_delivery, { sent: false, mode: "dev_noop" });

      const message = email.sent.at(-1);
      assert.equal(message?.to, "sita@dravya.test");
      assert.equal(message?.temporaryPassword, temporary);
      assert.equal(message?.employeeCode, created.user.employee_code);

      // The temporary password works by employee code, but only /me and change-password are reachable.
      const session = await login(created.user.employee_code!, temporary);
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
        body: { current_password: temporary, new_password: "onlyletters" },
      });
      assert.equal(weak.status, 400);

      const changed = await call("POST", "/api/auth/change-password", {
        token: session.token,
        body: { current_password: temporary, new_password: "SitaPass123" },
      });
      assert.equal(changed.status, 200);

      const unblocked = await call("GET", "/api/users", { token: session.token });
      assert.equal(unblocked.status, 200);
      assert.equal((await call("POST", "/api/auth/login", { body: { identifier: created.user.email, password: temporary } })).status, 401);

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

    it("instant kill-switch: a suspended MR's still-valid access JWT is refused on the very next request", async () => {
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

    it("M1: a suspension by a higher authority cannot be undone by the direct manager; only the CEO (or equal rank) can", async () => {
      const refreshToken = (await login(mr1.user.email, mr1.password)).refresh_token!;

      assert.equal((await setStatus(ceoToken, mr1.user.id, "SUSPENDED")).status, 200);
      const { rows } = await database.pg.query<{ status_changed_by: string; status_changed_by_role: string }>(
        "SELECT status_changed_by, status_changed_by_role FROM public.users WHERE id = $1",
        [mr1.user.id],
      );
      assert.deepEqual(rows[0], { status_changed_by: ceoId, status_changed_by_role: "CEO" });

      // The kill-switch also stops refresh: a suspended user can never mint another access token.
      const refreshed = await call("POST", "/api/auth/refresh", { body: { refresh_token: refreshToken } });
      assert.equal(refreshed.status, 401);
      assert.equal(errorCode(refreshed), "USER_SUSPENDED");

      const blocked = await setStatus(asm1.token, mr1.user.id, "ACTIVE");
      assert.equal(blocked.status, 403);
      assert.equal(errorCode(blocked), "SUSPENDED_BY_HIGHER_AUTHORITY");
      assert.equal(errorCode(await call("GET", "/api/auth/me", { token: mr1.token })), "USER_SUSPENDED", "still suspended");

      assert.equal((await setStatus(ceoToken, mr1.user.id, "ACTIVE")).status, 200);
      assert.equal((await call("GET", "/api/auth/me", { token: mr1.token })).status, 200);

      // Same-rank provenance is fine: the ASM suspended, so the ASM may reactivate.
      assert.equal((await setStatus(asm1.token, mr1.user.id, "SUSPENDED")).status, 200);
      assert.equal((await setStatus(asm1.token, mr1.user.id, "ACTIVE")).status, 200);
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

      const longAgo = Date.now() - 2 * 3_600_000;
      const expired = createJwtService(JWT_SECRET, () => longAgo).sign({ userId: ceoId, role: "CEO" }).token;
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

  describe("DPDP erasure (M5)", () => {
    let doctorId: string;
    let chemistId: string;

    before(async () => {
      const pg = database.pg;
      const [state] = (await pg.query<{ id: string }>("INSERT INTO public.states (code, name) VALUES ('ER', 'Erasure State') RETURNING id")).rows;
      const [city] = (await pg.query<{ id: string }>("INSERT INTO public.cities (state_id, code, name) VALUES ($1, 'ERC', 'Erasure City') RETURNING id", [state!.id])).rows;
      const [area] = (
        await pg.query<{ id: string }>(
          `INSERT INTO public.areas (city_id, name, code, area_code, sequence_number, created_by)
           VALUES ($1, 'Erasure Area', 'ERC-ERA-01', 'ERA', 1, $2) RETURNING id`,
          [city!.id, ceoId],
        )
      ).rows;
      const [micro] = (
        await pg.query<{ id: string }>(
          "INSERT INTO public.micro_areas (area_id, name, created_by) VALUES ($1, 'Block 1', $2) RETURNING id",
          [area!.id, ceoId],
        )
      ).rows;
      const [doctor] = (
        await pg.query<{ id: string }>(
          `INSERT INTO public.doctors (full_name, facility_type, micro_area_id, latitude, longitude, pin_accuracy_meters,
                                       pin_captured_at, status, created_by, approved_by, approved_at)
           VALUES ('Dr Erase Me', 'FRONT_DOOR', $1, 12.93, 77.58, 8, now(), 'ACTIVE', $2, $2, now()) RETURNING id`,
          [micro!.id, ceoId],
        )
      ).rows;
      const [chemist] = (
        await pg.query<{ id: string }>(
          `INSERT INTO public.chemists (name, micro_area_id, latitude, longitude, pin_accuracy_meters, pin_captured_at,
                                        status, created_by, approved_by, approved_at)
           VALUES ('Erase Pharma', $1, 12.93, 77.58, 8, now(), 'ACTIVE', $2, $2, now()) RETURNING id`,
          [micro!.id, ceoId],
        )
      ).rows;
      doctorId = doctor!.id;
      chemistId = chemist!.id;
    });

    const erase = (token: string | undefined, body: unknown) => call("POST", "/api/admin/erasure", { token, body });

    it("is CEO-only and authenticated", async () => {
      assert.equal((await erase(undefined, { entity_type: "DOCTOR", entity_id: doctorId })).status, 401);
      const { rows } = await database.pg.query<{ id: string; role: Role }>(
        "SELECT id, role FROM public.users WHERE role = 'MR' AND status = 'ACTIVE' ORDER BY created_at LIMIT 1",
      );
      assert.ok(rows[0], "an active MR exists");
      const mrToken = createJwtService(JWT_SECRET).sign({ userId: rows[0].id, role: rows[0].role }).token;
      const denied = await erase(mrToken, { entity_type: "DOCTOR", entity_id: doctorId });
      assert.equal(denied.status, 403);
      assert.equal((await database.pg.query("SELECT 1 FROM public.doctors WHERE id = $1", [doctorId])).rows.length, 1);
    });

    it("validates strictly: unknown keys, bad entity type and non-uuid ids are 400", async () => {
      for (const body of [
        { entity_type: "USER", entity_id: doctorId },
        { entity_type: "DOCTOR", entity_id: "not-a-uuid" },
        { entity_type: "DOCTOR", entity_id: doctorId, cascade: false },
        {},
      ]) {
        assert.equal((await erase(ceoToken, body)).status, 400, JSON.stringify(body));
      }
    });

    it("synchronously deletes a doctor and writes ERASURE_EXECUTED in the same transaction", async () => {
      const res = await erase(ceoToken, { entity_type: "DOCTOR", entity_id: doctorId });
      assert.equal(res.status, 200, JSON.stringify(res.body));
      const body = ErasureResponseSchema.parse(res.body);
      assert.equal(body.entity_id, doctorId);

      assert.equal((await database.pg.query("SELECT 1 FROM public.doctors WHERE id = $1", [doctorId])).rows.length, 0);
      const { rows } = await database.pg.query<{ actor_user_id: string; actor_role: string; action: string; resource_type: string; resource_id: string; filters: string }>(
        `SELECT actor_user_id, actor_role, action, resource_type, resource_id, request_filters::text AS filters
         FROM public.pii_access_audit WHERE id = $1`,
        [body.audit_id],
      );
      assert.equal(rows.length, 1);
      assert.deepEqual(
        [rows[0]!.actor_user_id, rows[0]!.actor_role, rows[0]!.action, rows[0]!.resource_type, rows[0]!.resource_id],
        [ceoId, "CEO", "ERASURE_EXECUTED", "doctor", doctorId],
      );
      assert.ok(!rows[0]!.filters.includes("Dr Erase Me"), "the audit row never keeps the erased person's details");

      const again = await erase(ceoToken, { entity_type: "DOCTOR", entity_id: doctorId });
      assert.equal(again.status, 404);
      assert.equal(errorCode(again), "DOCTOR_NOT_FOUND");
    });

    it("deletes a chemist, and a wrong entity_type cannot erase the other table's row", async () => {
      const wrongType = await erase(ceoToken, { entity_type: "DOCTOR", entity_id: chemistId });
      assert.equal(wrongType.status, 404);
      assert.equal((await database.pg.query("SELECT 1 FROM public.chemists WHERE id = $1", [chemistId])).rows.length, 1);

      const res = await erase(ceoToken, { entity_type: "CHEMIST", entity_id: chemistId });
      assert.equal(res.status, 200, JSON.stringify(res.body));
      assert.equal((await database.pg.query("SELECT 1 FROM public.chemists WHERE id = $1", [chemistId])).rows.length, 0);
      const { rows } = await database.pg.query<{ n: number }>(
        "SELECT count(*)::int AS n FROM public.pii_access_audit WHERE action = 'ERASURE_EXECUTED'",
      );
      assert.equal(rows[0]?.n, 2);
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

    it("M2: temporary_password is returned only when the welcome email was NOT delivered", async () => {
      const delivered: EmailService = {
        mode: "smtp",
        async sendWelcomeEmail() {
          return { sent: true, mode: "smtp" };
        },
      };
      const app = await startServer({ ...deps, email: delivered });
      try {
        const res = await app.call("POST", "/api/users", {
          token: ceoToken,
          body: { full_name: "Mail Up", email: "mailup@dravya.test", phone: "9876500021" },
        });
        assert.equal(res.status, 201, JSON.stringify(res.body));
        const created = CreateUserResponseSchema.parse(res.body);
        assert.deepEqual(created.email_delivery, { sent: true, mode: "smtp" });
        assert.equal(created.temporary_password, undefined);
        assert.ok(!JSON.stringify(res.body).includes("temporary_password"));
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

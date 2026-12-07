import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { z } from "zod";
import { createApiClient } from "../src/api/client";
import { AccountSuspendedError, ApiError, NetworkError, SessionExpiredError } from "../src/api/errors";
import { createSecureVault, VAULT_KEYS } from "../src/storage/secure-vault";
import {
  createMemorySecureStore,
  jsonResponse,
  nodeRandomBytes,
  REFRESH_TOKEN_1,
  REFRESH_TOKEN_2,
  safeUser,
  sleep,
} from "./support/fakes";

type Call = { url: string; method: string; headers: Record<string, string>; body: unknown };

function setup(handler: (call: Call) => Promise<Response> | Response) {
  const { store, map } = createMemorySecureStore({
    [VAULT_KEYS.accessToken]: "access-old",
    [VAULT_KEYS.refreshToken]: REFRESH_TOKEN_1,
  });
  const vault = createSecureVault(store, nodeRandomBytes);
  const calls: Call[] = [];
  const terminated: string[] = [];
  let expired = 0;

  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const call: Call = {
      url: String(input).replace("https://api.test", ""),
      method: init?.method ?? "GET",
      headers: (init?.headers ?? {}) as Record<string, string>,
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    };
    calls.push(call);
    return handler(call);
  }) as typeof fetch;

  const api = createApiClient({
    baseUrl: "https://api.test",
    vault,
    fetch: fetchImpl,
    onAccountTerminated: async (code) => {
      terminated.push(code);
    },
    onSessionExpired: async () => {
      expired += 1;
    },
  });
  return { api, map, calls, terminated, expired: () => expired };
}

const authHeader = (call: Call) => call.headers.Authorization;
const refreshOk = { token: "access-new", expires_at: "2026-12-07T06:00:00.000Z", refresh_token: REFRESH_TOKEN_2 };

describe("API client single-flight refresh mutex", () => {
  it("3 concurrent 401s trigger exactly one POST /api/auth/refresh and all 3 retry successfully", async () => {
    const ctx = setup(async (call) => {
      if (call.url === "/api/auth/refresh") {
        await sleep(25);
        return jsonResponse(200, refreshOk);
      }
      if (call.url === "/api/auth/me") {
        await sleep(5);
        return authHeader(call) === "Bearer access-new"
          ? jsonResponse(200, { user: safeUser() })
          : jsonResponse(401, { error: { code: "TOKEN_EXPIRED" } });
      }
      return jsonResponse(404, { error: { code: "NOT_FOUND" } });
    });

    const results = await Promise.all([ctx.api.getAuthMe(), ctx.api.getAuthMe(), ctx.api.getAuthMe()]);

    assert.equal(results.length, 3);
    for (const r of results) assert.equal(r.user.id, safeUser().id);
    const refreshes = ctx.calls.filter((c) => c.url === "/api/auth/refresh");
    assert.equal(refreshes.length, 1, "exactly one refresh request");
    assert.deepEqual(refreshes[0]?.body, { refresh_token: REFRESH_TOKEN_1 });
    assert.equal(refreshes[0]?.headers.Cookie, undefined, "mobile refresh never sends a cookie");
    assert.equal(ctx.calls.filter((c) => c.url === "/api/auth/me" && authHeader(c) === "Bearer access-new").length, 3);
    assert.equal(ctx.map.get(VAULT_KEYS.accessToken), "access-new");
    assert.equal(ctx.map.get(VAULT_KEYS.refreshToken), REFRESH_TOKEN_2, "rotated refresh token persisted");
    assert.equal(ctx.expired(), 0);
    assert.deepEqual(ctx.terminated, []);
  });

  it("a 401 arriving after another caller already rotated retries with the stored token instead of refreshing again", async () => {
    let meCalls = 0;
    const ctx = setup(async (call) => {
      if (call.url === "/api/auth/refresh") return jsonResponse(200, refreshOk);
      meCalls += 1;
      if (authHeader(call) === "Bearer access-new") return jsonResponse(200, { user: safeUser() });
      // The first request is slow: by the time its 401 lands, the second request has refreshed.
      await sleep(meCalls === 1 ? 40 : 0);
      return jsonResponse(401, { error: { code: "TOKEN_EXPIRED" } });
    });

    await Promise.all([ctx.api.getAuthMe(), sleep(5).then(() => ctx.api.getAuthMe())]);
    assert.equal(ctx.calls.filter((c) => c.url === "/api/auth/refresh").length, 1);
  });

  it("a rejected refresh token signs out (session expired) without the kill-switch", async () => {
    const ctx = setup((call) =>
      call.url === "/api/auth/refresh"
        ? jsonResponse(401, { error: { code: "UNAUTHORIZED" } })
        : jsonResponse(401, { error: { code: "TOKEN_EXPIRED" } }),
    );
    const results = await Promise.allSettled([ctx.api.getAuthMe(), ctx.api.getAuthMe()]);
    for (const r of results) {
      assert.equal(r.status, "rejected");
      assert.ok((r as PromiseRejectedResult).reason instanceof SessionExpiredError);
    }
    assert.equal(ctx.expired(), 1, "sign-out runs once");
    assert.deepEqual(ctx.terminated, []);
    assert.equal(ctx.calls.filter((c) => c.url === "/api/auth/refresh").length, 1);
  });

  it("network failures surface as NetworkError and never sign out or wipe", async () => {
    const ctx = setup(() => {
      throw new TypeError("Network request failed");
    });
    await assert.rejects(ctx.api.getAuthMe(), NetworkError);
    assert.equal(ctx.expired(), 0);
    assert.deepEqual(ctx.terminated, []);
    assert.equal(ctx.map.get(VAULT_KEYS.refreshToken), REFRESH_TOKEN_1);
  });
});

describe("API client kill-switch detection", () => {
  it("USER_SUSPENDED on a data request runs the wipe callback once and throws AccountSuspendedError", async () => {
    const ctx = setup(() => jsonResponse(401, { error: { code: "USER_SUSPENDED" } }));
    const results = await Promise.allSettled([ctx.api.getBootstrap(), ctx.api.getBootstrap(), ctx.api.getAuthMe()]);
    for (const r of results) {
      assert.equal(r.status, "rejected");
      const reason = (r as PromiseRejectedResult).reason as AccountSuspendedError;
      assert.ok(reason instanceof AccountSuspendedError);
      assert.equal(reason.code, "USER_SUSPENDED");
    }
    assert.deepEqual(ctx.terminated, ["USER_SUSPENDED"]);
    assert.equal(ctx.calls.filter((c) => c.url === "/api/auth/refresh").length, 0, "suspension is never refreshed");
  });

  it("USER_SUSPENDED returned by the refresh endpoint triggers the kill-switch", async () => {
    const ctx = setup((call) =>
      call.url === "/api/auth/refresh"
        ? jsonResponse(401, { error: { code: "USER_SUSPENDED" } })
        : jsonResponse(401, { error: { code: "TOKEN_EXPIRED" } }),
    );
    await assert.rejects(ctx.api.getAuthMe(), AccountSuspendedError);
    assert.deepEqual(ctx.terminated, ["USER_SUSPENDED"]);
    assert.equal(ctx.expired(), 0);
  });

  it("403 USER_SUSPENDED / USER_EXITED at login triggers the kill-switch", async () => {
    const ctx = setup(() => jsonResponse(403, { error: { code: "USER_EXITED" } }));
    await assert.rejects(ctx.api.login({ identifier: "asha@example.com", password: "x" }), AccountSuspendedError);
    assert.deepEqual(ctx.terminated, ["USER_EXITED"]);
  });

  it("403 SUSPENDED_BY_HIGHER_AUTHORITY is a manager-action refusal, not a self-suspension: no wipe", async () => {
    const ctx = setup(() => jsonResponse(403, { error: { code: "SUSPENDED_BY_HIGHER_AUTHORITY" } }));
    await assert.rejects(ctx.api.request("/api/users/x/status", { method: "PATCH", body: { status: "ACTIVE" }, schema: z.unknown() }), (err) => {
      assert.ok(err instanceof ApiError);
      assert.equal(err.code, "SUSPENDED_BY_HIGHER_AUTHORITY");
      return true;
    });
    assert.deepEqual(ctx.terminated, []);
  });
});

describe("API client mobile auth contract", () => {
  it("login posts { identifier, password } and stores both tokens from the JSON body", async () => {
    const ctx = setup(() =>
      jsonResponse(200, { token: "access-login", expires_at: "2026-12-07T06:00:00.000Z", refresh_token: REFRESH_TOKEN_2, user: safeUser() }),
    );
    const res = await ctx.api.login({ identifier: "asha@example.com", password: "Secret123" });
    assert.equal(res.user.role, "MR");
    assert.deepEqual(ctx.calls[0]?.body, { identifier: "asha@example.com", password: "Secret123" });
    assert.equal(ctx.map.get(VAULT_KEYS.accessToken), "access-login");
    assert.equal(ctx.map.get(VAULT_KEYS.refreshToken), REFRESH_TOKEN_2);
  });

  it("logout sends the refresh token in the JSON body and never throws", async () => {
    const ctx = setup(() => jsonResponse(500, { error: { code: "INTERNAL_ERROR" } }));
    await ctx.api.logout();
    assert.equal(ctx.calls[0]?.url, "/api/auth/logout");
    assert.deepEqual(ctx.calls[0]?.body, { refresh_token: REFRESH_TOKEN_1 });
  });
});

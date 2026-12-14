import {
  ChangePasswordRequestSchema,
  LoginRequestSchema,
  LoginResponseSchema,
  LogoutRequestSchema,
  MeBootstrapResponseSchema,
  MeResponseSchema,
  RefreshTokenRequestSchema,
  RefreshTokenResponseSchema,
  SyncBatchResponseSchema,
  type ChangePasswordRequest,
  type LoginRequest,
  type LoginResponse,
  type MeBootstrapResponse,
  type MeResponse,
  type SyncBatchResponse,
  type SyncItem,
} from "@dravya/shared";
import { z } from "zod";
import type { SecureVault } from "../storage/secure-vault";
import { timedSignal } from "./abort";
import {
  AccountSuspendedError,
  ApiError,
  ApiErrorEnvelopeSchema,
  isAbortError,
  isAccountTerminatedCode,
  NetworkError,
  REFRESHABLE_401_CODES,
  ResponseContractError,
  SessionExpiredError,
  type AccountTerminatedCode,
} from "./errors";
import { buildSyncBatchBody } from "./sync-batch";

export const DEFAULT_REQUEST_TIMEOUT_MS = 15_000;
const LOGOUT_TIMEOUT_MS = 5_000;

const LogoutResponseSchema = z.strictObject({ ok: z.literal(true) });

/** Mobile login: the rotating refresh token must come back in the JSON body (no cookies on native). */
const MobileLoginResponseSchema = LoginResponseSchema.extend({ refresh_token: LoginResponseSchema.shape.refresh_token.unwrap() });
const MobileRefreshResponseSchema = RefreshTokenResponseSchema.extend({
  refresh_token: RefreshTokenResponseSchema.shape.refresh_token.unwrap(),
});

type HttpMethod = "GET" | "POST" | "PATCH" | "PUT" | "DELETE";

export type RequestOptions<S extends z.ZodType> = {
  method?: HttpMethod;
  body?: unknown;
  schema: S;
  signal?: AbortSignal;
  timeoutMs?: number;
};

export type ApiClientDeps = {
  baseUrl: string;
  vault: Pick<SecureVault, "getAccessToken" | "getRefreshToken" | "setSessionTokens">;
  fetch?: typeof fetch;
  timeoutMs?: number;
  /** Kill-switch: must wipe the device session (src/session/wipe.ts). Awaited before AccountSuspendedError is thrown. */
  onAccountTerminated: (code: AccountTerminatedCode) => Promise<void>;
  /** Refresh token rejected: sign out (tokens only; unsynced local data is preserved). */
  onSessionExpired: () => Promise<void>;
};

export type ApiClient = ReturnType<typeof createApiClient>;

export function createApiClient(deps: ApiClientDeps) {
  const fetchImpl = deps.fetch ?? fetch;
  const defaultTimeout = deps.timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;

  /** Single-flight mutex: concurrent 401s share one POST /api/auth/refresh, so a rotated token is never replayed. */
  let refreshInFlight: Promise<string> | null = null;
  let terminating: Promise<void> | null = null;
  let expiring: Promise<void> | null = null;

  const send = async (
    path: string,
    init: { method: HttpMethod; body?: unknown; token?: string | null; signal?: AbortSignal; timeoutMs?: number },
  ): Promise<Response> => {
    const timer = timedSignal(init.timeoutMs ?? defaultTimeout, init.signal);
    const headers: Record<string, string> = { Accept: "application/json" };
    if (init.body !== undefined) headers["Content-Type"] = "application/json";
    if (init.token) headers.Authorization = `Bearer ${init.token}`;
    try {
      return await fetchImpl(`${deps.baseUrl}${path}`, {
        method: init.method,
        headers,
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
        // Never send cookies: the API treats cookie-less, Origin-less auth calls as the mobile JSON-body mode.
        credentials: "omit",
        signal: timer.signal,
      });
    } catch (err) {
      if (init.signal?.aborted && !timer.didTimeout()) throw err;
      throw new NetworkError(timer.didTimeout() || isAbortError(err));
    } finally {
      timer.dispose();
    }
  };

  const toApiError = async (res: Response): Promise<ApiError> => {
    let body: unknown = null;
    try {
      body = await res.json();
    } catch {
      // Non-JSON error bodies (proxies, gateways) carry no usable code.
    }
    const parsed = ApiErrorEnvelopeSchema.safeParse(body);
    return parsed.success
      ? new ApiError(res.status, parsed.data.error.code, parsed.data.error.details)
      : new ApiError(res.status, `HTTP_${res.status}`);
  };

  const parseBody = async <S extends z.ZodType>(res: Response, schema: S, path: string): Promise<z.output<S>> => {
    let body: unknown;
    try {
      body = await res.json();
    } catch {
      throw new ResponseContractError(path);
    }
    const parsed = schema.safeParse(body);
    if (!parsed.success) throw new ResponseContractError(path);
    return parsed.data;
  };

  /** Runs the kill-switch once for any number of concurrent USER_SUSPENDED / USER_EXITED responses. */
  const throwIfTerminated = async (err: ApiError): Promise<void> => {
    if (!isAccountTerminatedCode(err.code)) return;
    terminating ??= deps.onAccountTerminated(err.code).finally(() => {
      terminating = null;
    });
    await terminating.catch(() => undefined);
    throw new AccountSuspendedError(err.code);
  };

  const expireSession = async (): Promise<never> => {
    expiring ??= deps.onSessionExpired().finally(() => {
      expiring = null;
    });
    await expiring.catch(() => undefined);
    throw new SessionExpiredError();
  };

  const doRefresh = async (): Promise<string> => {
    const refreshToken = await deps.vault.getRefreshToken();
    if (!refreshToken) return expireSession();

    const body = RefreshTokenRequestSchema.parse({ refresh_token: refreshToken });
    const res = await send("/api/auth/refresh", { method: "POST", body });
    if (!res.ok) {
      const err = await toApiError(res);
      await throwIfTerminated(err);
      // 401 = expired / revoked / reused family; 400 = malformed stored token. 429 / 5xx keep the session.
      if (err.status === 401 || err.status === 400) return expireSession();
      throw err;
    }
    const tokens = await parseBody(res, MobileRefreshResponseSchema, "/api/auth/refresh");
    await deps.vault.setSessionTokens({ accessToken: tokens.token, refreshToken: tokens.refresh_token });
    return tokens.token;
  };

  const refreshAccessToken = (): Promise<string> => {
    refreshInFlight ??= doRefresh().finally(() => {
      refreshInFlight = null;
    });
    return refreshInFlight;
  };

  /** Authenticated request with one transparent refresh-and-retry on a refreshable 401. */
  const request = async <S extends z.ZodType>(path: string, options: RequestOptions<S>): Promise<z.output<S>> => {
    const method = options.method ?? "GET";
    const call = (token: string) =>
      send(path, { method, body: options.body, token, signal: options.signal, timeoutMs: options.timeoutMs });

    let token = (await deps.vault.getAccessToken()) ?? (await refreshAccessToken());
    let res = await call(token);

    if (res.status === 401) {
      const err = await toApiError(res);
      await throwIfTerminated(err);
      if (!REFRESHABLE_401_CODES.has(err.code)) throw err;
      // Another caller may already have rotated the token while this request was in flight.
      const stored = await deps.vault.getAccessToken();
      token = stored && stored !== token ? stored : await refreshAccessToken();
      res = await call(token);
    }

    if (!res.ok) {
      const err = await toApiError(res);
      await throwIfTerminated(err);
      throw err;
    }
    return parseBody(res, options.schema, path);
  };

  return {
    request,
    refreshAccessToken,

    async login(input: LoginRequest): Promise<LoginResponse> {
      const body = LoginRequestSchema.parse(input);
      const res = await send("/api/auth/login", { method: "POST", body });
      if (!res.ok) {
        const err = await toApiError(res);
        await throwIfTerminated(err);
        throw err;
      }
      const session = await parseBody(res, MobileLoginResponseSchema, "/api/auth/login");
      await deps.vault.setSessionTokens({ accessToken: session.token, refreshToken: session.refresh_token });
      return session;
    },

    /** Best-effort revocation of the refresh-token family. Never throws; local sign-out proceeds regardless. */
    async logout(): Promise<void> {
      try {
        const refreshToken = await deps.vault.getRefreshToken();
        if (!refreshToken) return;
        const body = LogoutRequestSchema.parse({ refresh_token: refreshToken });
        const res = await send("/api/auth/logout", { method: "POST", body, timeoutMs: LOGOUT_TIMEOUT_MS });
        if (res.ok) await parseBody(res, LogoutResponseSchema, "/api/auth/logout");
      } catch {
        // Offline or server error: the 30-day refresh token still dies with the local wipe and server expiry.
      }
    },

    /** GET /api/auth/me: SafeUser incl. must_change_password; allowed while a password change is pending. */
    getAuthMe: (signal?: AbortSignal): Promise<MeResponse> =>
      request("/api/auth/me", { schema: MeResponseSchema, signal }),

    /** GET /api/me: territory, consent ledger and unread count. 403 PASSWORD_CHANGE_REQUIRED until changed. */
    getBootstrap: (signal?: AbortSignal): Promise<MeBootstrapResponse> =>
      request("/api/me", { schema: MeBootstrapResponseSchema, signal }),

    changePassword: (input: ChangePasswordRequest): Promise<MeResponse> =>
      request("/api/auth/change-password", {
        method: "POST",
        body: ChangePasswordRequestSchema.parse(input),
        schema: MeResponseSchema,
      }),

    postSyncBatch: (items: SyncItem[], signal?: AbortSignal): Promise<SyncBatchResponse> =>
      request("/api/sync/batch", {
        method: "POST",
        body: buildSyncBatchBody(items),
        schema: SyncBatchResponseSchema,
        signal,
      }),
  };
}

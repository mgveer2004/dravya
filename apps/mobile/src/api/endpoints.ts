import {
  AlertListResponseSchema,
  AssignAreaMrRequestSchema,
  ChemistVisitRecapsResponseSchema,
  CreateUserRequestSchema,
  CreateUserResponseSchema,
  DirectMessageListResponseSchema,
  DirectMessageThreadsResponseSchema,
  DoctorVisitRecapsResponseSchema,
  JointVisitListResponseSchema,
  MarkThreadReadResponseSchema,
  MrPerformanceResponseSchema,
  MrPerformanceUncomparedResponseSchema,
  MrPlannerResponseSchema,
  MrProfileResponseSchema,
  MrSummaryResponseSchema,
  ProductListResponseSchema,
  SafeUserSchema,
  SendDirectMessageResponseSchema,
  TeamSummaryResponseSchema,
  TrackingSettingsResponseSchema,
  UpdateUserStatusRequestSchema,
  UpsertMrMonthlyTargetResponseSchema,
  VISIT_RECAP_MAX_LIMIT,
  type AlertListResponse,
  type ChemistVisitRecapsResponse,
  type CreateUserResponse,
  type DirectMessageListResponse,
  type DirectMessageThreadsResponse,
  type DoctorVisitRecapsResponse,
  type JointVisitListResponse,
  type MarkThreadReadResponse,
  type MrPerformanceResponse,
  type MrPerformanceUncomparedResponse,
  type MrPlannerResponse,
  type MrProfileResponse,
  type MrSummaryResponse,
  type ProductListResponse,
  type SafeUser,
  type SendDirectMessageResponse,
  type TeamSummaryResponse,
  type TrackingSettingsResponse,
  type UpsertMrMonthlyTargetResponse,
} from "@dravya/shared";
import { z } from "zod";
import type { ApiClient } from "./client";
import { MorningBundleResponseSchema, type MorningBundleResponse } from "./morning-bundle";
import {
  ApprovalListResponseSchema,
  AssignAreaMrResponseSchema,
  ChemistDetailResponseSchema,
  DoctorDetailResponseSchema,
  LinkRequestListResponseSchema,
  MarkNotificationReadResponseSchema,
  MyTerritoriesResponseSchema,
  NotificationListResponseSchema,
  PlannerEventListResponseSchema,
  RoutePlanListResponseSchema,
  UnassignAreaMrResponseSchema,
  type ApprovalListResponse,
  type AssignAreaMrResponse,
  type EntityDetail,
  type LinkRequestListResponse,
  type MyTerritoriesResponse,
  type NotificationItem,
  type NotificationListResponse,
  type PlannerEventListResponse,
  type RoutePlanListResponse,
  type UnassignAreaMrResponse,
} from "./read-models";

/** The only statuses the ASM app may set: suspend and reactivate. Marking an MR as exited is an RBM-and-above action. */
export const ASM_MR_STATUSES = ["ACTIVE", "SUSPENDED"] as const;
export type AsmMrStatus = (typeof ASM_MR_STATUSES)[number];

const UpdateUserStatusResponseSchema = z.object({ user: SafeUserSchema });

/** Query-string builder: drops undefined values and percent-encodes the rest (no token ever goes in a URL). */
export function buildQuery(params: Record<string, string | number | undefined>): string {
  const parts = Object.entries(params)
    .filter((entry): entry is [string, string | number] => entry[1] !== undefined)
    .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`);
  return parts.length === 0 ? "" : `?${parts.join("&")}`;
}

export type Endpoints = ReturnType<typeof createEndpoints>;

/**
 * Every typed GET the Step 4.2 screens need. Each response is validated by the @dravya/shared schema where one
 * exists, otherwise by the tolerant read model in ./read-models (the API builds those bodies inline).
 */
export function createEndpoints(api: Pick<ApiClient, "request">) {
  const get = <S extends z.ZodType>(path: string, schema: S, signal?: AbortSignal) =>
    api.request(path, { schema, signal });

  return {
    /** GET /api/routes: the MR's own PUBLISHED plans (managers also see drafts), stops and targets included. */
    getRoutes: (
      query: { from: string; to: string; limit?: number; cursor?: string },
      signal?: AbortSignal,
    ): Promise<RoutePlanListResponse> =>
      get(`/api/routes${buildQuery({ from: query.from, to: query.to, limit: query.limit, cursor: query.cursor })}`, RoutePlanListResponseSchema, signal),

    /** GET /api/products: the ACTIVE catalog, keyset-paginated (`nextCursor`, camelCase). */
    getProductsPage: (query: { limit?: number; cursor?: string } = {}, signal?: AbortSignal): Promise<ProductListResponse> =>
      get(`/api/products${buildQuery({ limit: query.limit, cursor: query.cursor })}`, ProductListResponseSchema, signal),

    /**
     * GET /api/morning-bundle: catalog competitor presets, active launch surveys, and per-doctor visit metadata
     * the Step 4.5 forms need offline. Naturally bounded (no cursor).
     */
    getMorningBundle: (signal?: AbortSignal): Promise<MorningBundleResponse> =>
      get("/api/morning-bundle", MorningBundleResponseSchema, signal),

    /** GET /api/my-territories: MR = assigned Areas + Micro-Areas, ASM = Zones -> Areas -> assigned MR. */
    getMyTerritories: (signal?: AbortSignal): Promise<MyTerritoriesResponse> =>
      get("/api/my-territories", MyTerritoriesResponseSchema, signal),

    /** GET /api/doctors/:id, reduced to what route cards need (the rest of the DTO is dropped at parse time). */
    getDoctorDetail: async (id: string, signal?: AbortSignal): Promise<EntityDetail> => {
      const { doctor } = await get(`/api/doctors/${encodeURIComponent(id)}`, DoctorDetailResponseSchema, signal);
      return { area_name: doctor.territory.area?.name ?? null, micro_area_name: doctor.territory.micro_area.name, customer_status: null };
    },

    /** GET /api/chemists/:id, including the NEW / EXISTING `customer_status`. */
    getChemistDetail: async (id: string, signal?: AbortSignal): Promise<EntityDetail> => {
      const { chemist } = await get(`/api/chemists/${encodeURIComponent(id)}`, ChemistDetailResponseSchema, signal);
      return {
        area_name: chemist.territory.area?.name ?? null,
        micro_area_name: chemist.territory.micro_area.name,
        customer_status: chemist.customer_status,
      };
    },

    /** GET /api/doctors/:id/visit-recaps: the doctor's last visits by any MR, newest first (at most 8). */
    getDoctorVisitRecaps: (doctorId: string, options: { limit?: number; signal?: AbortSignal } = {}): Promise<DoctorVisitRecapsResponse> =>
      get(
        `/api/doctors/${encodeURIComponent(doctorId)}/visit-recaps${buildQuery({ limit: options.limit ?? VISIT_RECAP_MAX_LIMIT })}`,
        DoctorVisitRecapsResponseSchema,
        options.signal,
      ),

    /** GET /api/chemists/:id/visit-recaps: the chemist's last visits by any MR, newest first (at most 8). */
    getChemistVisitRecaps: (chemistId: string, options: { limit?: number; signal?: AbortSignal } = {}): Promise<ChemistVisitRecapsResponse> =>
      get(
        `/api/chemists/${encodeURIComponent(chemistId)}/visit-recaps${buildQuery({ limit: options.limit ?? VISIT_RECAP_MAX_LIMIT })}`,
        ChemistVisitRecapsResponseSchema,
        options.signal,
      ),

    /** GET /api/reports/mr-summary?mrId&from&to. An MR with no `mrId` gets their own KPIs; a manager names one MR. */
    getMrSummary: (query: { from: string; to: string; mrId?: string }, signal?: AbortSignal): Promise<MrSummaryResponse> =>
      get(`/api/reports/mr-summary${buildQuery({ mrId: query.mrId, from: query.from, to: query.to })}`, MrSummaryResponseSchema, signal),

    /**
     * GET /api/mrs/:mrId/profile?from&to: one MR's identity, Areas, territory counts and KPIs over an inclusive IST
     * range (both or neither; neither is the current IST month to date), plus that month's target when the range is one month.
     */
    getMrProfile: (query: { mrId: string; from?: string; to?: string }, signal?: AbortSignal): Promise<MrProfileResponse> =>
      get(`/api/mrs/${encodeURIComponent(query.mrId)}/profile${buildQuery({ from: query.from, to: query.to })}`, MrProfileResponseSchema, signal),

    /**
     * PUT /api/asm/targets: sets or edits an MR's POB target for the current or next IST month. Call targets are omitted,
     * so they are 0 on create and keep their stored value on edit.
     */
    upsertMrMonthlyTarget: (body: { mrUserId: string; monthYear: string; pobTarget: number }): Promise<UpsertMrMonthlyTargetResponse> =>
      api.request("/api/asm/targets", {
        method: "PUT",
        body: { mrUserId: body.mrUserId, monthYear: body.monthYear, pobTarget: body.pobTarget },
        schema: UpsertMrMonthlyTargetResponseSchema,
      }),

    /** GET /api/reports/team-summary?from&to. Per-MR rows are keyset-paginated (limit <= 100). */
    getTeamSummary: (query: { from: string; to: string; limit?: number }, signal?: AbortSignal): Promise<TeamSummaryResponse> =>
      get(`/api/reports/team-summary${buildQuery(query)}`, TeamSummaryResponseSchema, signal),

    /** GET /api/approvals: pending Doctor / Chemist submissions (snake_case `next_cursor`). */
    getApprovals: (
      query: { status?: "PENDING_APPROVAL" | "PIN_REDROP_REQUIRED"; limit?: number; cursor?: string },
      signal?: AbortSignal,
    ): Promise<ApprovalListResponse> => get(`/api/approvals${buildQuery(query)}`, ApprovalListResponseSchema, signal),

    /** GET /api/joint-visits: the ASM's joint-visit bell cards (camelCase `nextCursor`). */
    getJointVisits: (
      query: { status?: "PENDING" | "NO" | "EXPIRED" | "JOINT_VISIT"; limit?: number; cursor?: string },
      signal?: AbortSignal,
    ): Promise<JointVisitListResponse> => get(`/api/joint-visits${buildQuery(query)}`, JointVisitListResponseSchema, signal),

    /** GET /api/link-requests: Doctor <-> Chemist link requests visible to the caller (snake_case `next_cursor`). */
    getLinkRequests: (
      query: { status?: "PENDING_APPROVAL" | "APPROVED" | "REJECTED"; limit?: number; cursor?: string },
      signal?: AbortSignal,
    ): Promise<LinkRequestListResponse> => get(`/api/link-requests${buildQuery(query)}`, LinkRequestListResponseSchema, signal),

    /** GET /api/alerts: Red / Yellow field alerts in the manager's subtree, newest first (camelCase `nextCursor`). */
    getAlerts: (query: { from?: string; to?: string; limit?: number; cursor?: string } = {}, signal?: AbortSignal): Promise<AlertListResponse> =>
      get(`/api/alerts${buildQuery(query)}`, AlertListResponseSchema, signal),

    /** GET /api/my-planner: the caller's own private diary entries overlapping [from, to] (ISO instants), soonest first. */
    getPlannerEvents: (query: { from: string; to: string; limit?: number; cursor?: string }, signal?: AbortSignal): Promise<PlannerEventListResponse> =>
      get(`/api/my-planner${buildQuery(query)}`, PlannerEventListResponseSchema, signal),

    /** GET /api/notifications: own notifications, newest first, plus the total unread count. */
    getNotifications: (
      query: { limit?: number; cursor?: string; unread?: "true" | "false" } = {},
      signal?: AbortSignal,
    ): Promise<NotificationListResponse> => get(`/api/notifications${buildQuery(query)}`, NotificationListResponseSchema, signal),

    /** GET /api/tracking-settings: the live system_settings thresholds (a small fixed table, intentionally unpaginated). */
    getTrackingSettings: (signal?: AbortSignal): Promise<TrackingSettingsResponse> =>
      get("/api/tracking-settings", TrackingSettingsResponseSchema, signal),

    /** GET /api/me/performance: live MR scorecard for the IST month or today, including the ASM target when one exists. */
    getMyPerformance: (
      query: { period: "month" | "today"; month: string },
      signal?: AbortSignal,
    ): Promise<MrPerformanceResponse> =>
      get(`/api/me/performance${buildQuery({ period: query.period, month: query.month })}`, MrPerformanceResponseSchema, signal),

    /** GET /api/me/performance with `compare=false`: the same scorecard without the month-over-month scans (`comparison: null`). */
    getMyPerformanceUncompared: (
      query: { period: "month" | "today"; month: string },
      signal?: AbortSignal,
    ): Promise<MrPerformanceUncomparedResponse> =>
      get(
        `/api/me/performance${buildQuery({ period: query.period, month: query.month, compare: "false" })}`,
        MrPerformanceUncomparedResponseSchema,
        signal,
      ),

    /** GET /api/me/planner: published routes in an inclusive date window (max 62 days), with read-only stop previews. */
    getMyPlanner: (query: { from: string; to: string }, signal?: AbortSignal): Promise<MrPlannerResponse> =>
      get(`/api/me/planner${buildQuery(query)}`, MrPlannerResponseSchema, signal),

    /** PATCH /api/notifications/:id/read: idempotent (the original read time is kept). */
    markNotificationRead: async (id: string, signal?: AbortSignal): Promise<NotificationItem> => {
      const { notification } = await api.request(`/api/notifications/${encodeURIComponent(id)}/read`, {
        method: "PATCH",
        body: {},
        schema: MarkNotificationReadResponseSchema,
        signal,
      });
      return notification;
    },

    /** GET /api/messages/threads: the caller's direct MR <-> ASM counterparts with last message and unread counts. */
    listMessageThreads: (signal?: AbortSignal): Promise<DirectMessageThreadsResponse> =>
      get("/api/messages/threads", DirectMessageThreadsResponseSchema, signal),

    /** GET /api/messages/threads/:peerId: one conversation, newest first, keyset-paginated by message id. */
    getMessageThread: (
      peerId: string,
      params: { limit?: number; cursor?: string } = {},
      signal?: AbortSignal,
    ): Promise<DirectMessageListResponse> =>
      get(
        `/api/messages/threads/${encodeURIComponent(peerId)}${buildQuery({ limit: params.limit, cursor: params.cursor })}`,
        DirectMessageListResponseSchema,
        signal,
      ),

    /** POST /api/messages/threads/:peerId: online-only send; a repeated `client_uuid` returns the original message. */
    sendDirectMessage: (peerId: string, body: { body: string; client_uuid?: string }): Promise<SendDirectMessageResponse> =>
      api.request(`/api/messages/threads/${encodeURIComponent(peerId)}`, {
        method: "POST",
        body: { body: body.body, client_uuid: body.client_uuid },
        schema: SendDirectMessageResponseSchema,
      }),

    /** POST /api/messages/threads/:peerId/read: stamps every unread message the peer sent to the caller. */
    markMessageThreadRead: (peerId: string): Promise<MarkThreadReadResponse> =>
      api.request(`/api/messages/threads/${encodeURIComponent(peerId)}/read`, {
        method: "POST",
        body: {},
        schema: MarkThreadReadResponseSchema,
      }),

    /**
     * POST /api/users: an ASM creates an MR on their own team (role and manager come from the server). The body is
     * re-parsed through the strict shared schema, so only `full_name`, `email` and `phone` (as +91XXXXXXXXXX) go out.
     * `temporary_password` comes back only when the welcome email was not sent.
     */
    createMr: (body: { full_name: string; email: string; phone: string }): Promise<CreateUserResponse> =>
      api.request("/api/users", {
        method: "POST",
        body: CreateUserRequestSchema.parse({ full_name: body.full_name, email: body.email, phone: body.phone }),
        schema: CreateUserResponseSchema,
      }),

    /** PATCH /api/users/:id/status: suspend or reactivate a direct-report MR. */
    updateMrStatus: async (mrId: string, status: AsmMrStatus): Promise<SafeUser> => {
      if (!(ASM_MR_STATUSES as readonly string[]).includes(status)) throw new Error(`Unsupported MR status: ${status}`);
      const { user } = await api.request(`/api/users/${encodeURIComponent(mrId)}/status`, {
        method: "PATCH",
        body: UpdateUserStatusRequestSchema.parse({ status }),
        schema: UpdateUserStatusResponseSchema,
      });
      return user;
    },

    /** POST /api/areas/:areaId/mr: assigns a vacant Area, or atomically swaps the active MR of an occupied one. */
    assignAreaMr: (areaId: string, mrId: string): Promise<AssignAreaMrResponse> =>
      api.request(`/api/areas/${encodeURIComponent(areaId)}/mr`, {
        method: "POST",
        body: AssignAreaMrRequestSchema.parse({ mr_id: mrId }),
        schema: AssignAreaMrResponseSchema,
      }),

    /** DELETE /api/areas/:areaId/mr: the Area becomes vacant at once; assignment history and visits stay. */
    unassignAreaMr: (areaId: string): Promise<UnassignAreaMrResponse> =>
      api.request(`/api/areas/${encodeURIComponent(areaId)}/mr`, { method: "DELETE", schema: UnassignAreaMrResponseSchema }),
  };
}

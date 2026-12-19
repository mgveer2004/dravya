import {
  StockHistoryResponseSchema,
  type CreateChemistRequest,
  type CreateDoctorRequest,
  type CreateLinkRequest,
  type MrUpdateChemistRequest,
  type MrUpdateDoctorRequest,
  type StockHistoryResponse,
} from "@dravya/shared";
import type { z } from "zod";
import type { ApiClient } from "./client";
import {
  ChemistPageSchema,
  CityListResponseSchema,
  CreatedChemistResponseSchema,
  CreatedDoctorResponseSchema,
  CreatedLinkRequestResponseSchema,
  DoctorPageSchema,
  MainGatePageSchema,
  MicroAreaListResponseSchema,
  StateListResponseSchema,
  type ChemistDto,
  type CityOption,
  type DoctorDto,
  type MainGateDto,
  type MicroAreaOption,
  type StateOption,
} from "./directory-models";
import { buildQuery } from "./endpoints";

export type DirectoryEndpoints = ReturnType<typeof createDirectoryEndpoints>;

const PAGE_LIMIT = 100;
/** Safety valve: 20 pages x 100 rows. An MR's own Areas never come close; this only stops a runaway cursor loop. */
const MAX_PAGES = 20;

/** Drains a keyset-paginated list (limit 100, the hard server cap) into one array. */
async function drain<T>(fetchPage: (cursor: string | undefined) => Promise<{ items: T[]; next_cursor: string | null }>): Promise<T[]> {
  const all: T[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const result = await fetchPage(cursor);
    all.push(...result.items);
    if (result.next_cursor === null) break;
    cursor = result.next_cursor;
  }
  return all;
}

/**
 * Typed Directory fetchers: the MR's RLS-scoped doctors and chemists (their Areas only), the DB-driven territory
 * cascade, shelf-stock history, and the two create calls (always land as PENDING_APPROVAL; the database stamps that).
 */
export function createDirectoryEndpoints(api: Pick<ApiClient, "request">) {
  const get = <S extends z.ZodType>(path: string, schema: S, signal?: AbortSignal) => api.request(path, { schema, signal });

  return {
    /** GET /api/doctors, every page. RLS limits an MR to the doctors in their assigned Areas (+ their own pending rows). */
    listDoctors: (signal?: AbortSignal): Promise<DoctorDto[]> =>
      drain((cursor) => get(`/api/doctors${buildQuery({ limit: PAGE_LIMIT, cursor })}`, DoctorPageSchema, signal)),

    /** GET /api/chemists, every page (same scoping). */
    listChemists: (signal?: AbortSignal): Promise<ChemistDto[]> =>
      drain((cursor) => get(`/api/chemists${buildQuery({ limit: PAGE_LIMIT, cursor })}`, ChemistPageSchema, signal)),

    /** GET /api/doctors/:id: one doctor in the Directory shape (RLS: 404 outside the MR's Areas). */
    getDoctor: async (id: string, signal?: AbortSignal): Promise<DoctorDto> =>
      (await get(`/api/doctors/${encodeURIComponent(id)}`, CreatedDoctorResponseSchema, signal)).doctor,

    /** GET /api/chemists/:id: one chemist in the Directory shape (same scoping). */
    getChemist: async (id: string, signal?: AbortSignal): Promise<ChemistDto> =>
      (await get(`/api/chemists/${encodeURIComponent(id)}`, CreatedChemistResponseSchema, signal)).chemist,

    /** GET /api/geography/states: bounded (<= 36) and already RLS-scoped to the caller. */
    listStates: async (signal?: AbortSignal): Promise<StateOption[]> =>
      (await get("/api/geography/states", StateListResponseSchema, signal)).items,

    /** GET /api/geography/cities (Regions), every page, RLS-scoped. */
    listCities: (signal?: AbortSignal): Promise<CityOption[]> =>
      drain((cursor) => get(`/api/geography/cities${buildQuery({ limit: PAGE_LIMIT, cursor })}`, CityListResponseSchema, signal)),

    /** GET /api/areas/:areaId/micro-areas, every page. */
    listMicroAreas: (areaId: string, signal?: AbortSignal): Promise<MicroAreaOption[]> =>
      drain((cursor) =>
        get(`/api/areas/${encodeURIComponent(areaId)}/micro-areas${buildQuery({ limit: PAGE_LIMIT, cursor })}`, MicroAreaListResponseSchema, signal),
      ),

    /** GET /api/doctors/main-gates: ACTIVE Main Gate hospitals of one Micro-Area, for "Join Existing Hospital". */
    listMainGates: (microAreaId: string, signal?: AbortSignal): Promise<MainGateDto[]> =>
      drain((cursor) => get(`/api/doctors/main-gates${buildQuery({ microAreaId, limit: PAGE_LIMIT, cursor })}`, MainGatePageSchema, signal)),

    /** GET /api/doctors|chemists/:id/stock-history: newest first, first page (<= 50) for the profile sheet. */
    getStockHistory: (kind: "doctor" | "chemist", id: string, signal?: AbortSignal): Promise<StockHistoryResponse> =>
      get(`/api/${kind}s/${encodeURIComponent(id)}/stock-history${buildQuery({ limit: 50 })}`, StockHistoryResponseSchema, signal),

    /** POST /api/doctors (strict body, already parsed against CreateDoctorRequestSchema by the caller). 201 new, 200 client_uuid replay. */
    createDoctor: async (body: CreateDoctorRequest, signal?: AbortSignal): Promise<DoctorDto> =>
      (await api.request("/api/doctors", { method: "POST", body, schema: CreatedDoctorResponseSchema, signal })).doctor,

    /** POST /api/chemists. */
    createChemist: async (body: CreateChemistRequest, signal?: AbortSignal): Promise<ChemistDto> =>
      (await api.request("/api/chemists", { method: "POST", body, schema: CreatedChemistResponseSchema, signal })).chemist,

    /** PATCH /api/doctors/:id as an MR: contact / OPD window any time, fill-once fields only while empty (409 FIELD_ALREADY_SET). */
    updateDoctor: async (id: string, body: MrUpdateDoctorRequest, signal?: AbortSignal): Promise<DoctorDto> =>
      (await api.request(`/api/doctors/${encodeURIComponent(id)}`, { method: "PATCH", body, schema: CreatedDoctorResponseSchema, signal })).doctor,

    /** PATCH /api/chemists/:id as an MR (contact any time, drug license once). */
    updateChemist: async (id: string, body: MrUpdateChemistRequest, signal?: AbortSignal): Promise<ChemistDto> =>
      (await api.request(`/api/chemists/${encodeURIComponent(id)}`, { method: "PATCH", body, schema: CreatedChemistResponseSchema, signal })).chemist,

    /** POST /api/link-requests: files a Doctor <-> Chemist link as PENDING_APPROVAL for the ASM (never links directly). */
    createLinkRequest: async (body: CreateLinkRequest, signal?: AbortSignal): Promise<{ id: string; status: string }> =>
      (await api.request("/api/link-requests", { method: "POST", body, schema: CreatedLinkRequestResponseSchema, signal })).link_request,
  };
}

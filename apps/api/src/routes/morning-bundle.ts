import type { DoctorBundleMetadata, LaunchSurveySummary, ProductCatalogItem, Role } from "@dravya/shared";
import type { RequestHandler } from "express";
import type { Sessions } from "../db/session.ts";
import type { RouteSpec } from "../http/routes.ts";
import { authOf } from "../middleware/require-auth.ts";
import { readDisplayOrder, readSpecialtyPitches, readStringList } from "./product-fields.ts";
import { VISIT9_DISPUTE_CAP } from "./visit-stage.ts";

export type MorningBundleDeps = { sessions: Sessions };

const MR_ONLY: readonly Role[] = ["MR"];

/** Naturally bounded prefetch (no cursor): the active catalog, live surveys and the MR's own territory. */
const PRODUCTS_MAX = 500;
const SURVEYS_MAX = 50;
const DOCTORS_MAX = 2000;

export type MorningBundleResponse = {
  products: ProductCatalogItem[];
  launchSurveys: LaunchSurveySummary[];
  /** Keyed by doctor id: every ACTIVE doctor in the MR's micro areas. */
  doctors: Record<string, DoctorBundleMetadata>;
};

type ProductRow = {
  id: string;
  name: string;
  category: string;
  default_competitors: unknown;
  product_code: string | null;
  dosage_form: string | null;
  therapy_area: string | null;
  secondary_therapy_areas: unknown;
  composition: string | null;
  tagline: string | null;
  highlights: unknown;
  indications: unknown;
  specialty_pitches: unknown;
  usage_directions: string | null;
  image_url: string | null;
  display_order: number | string;
};
type SurveyRow = {
  id: string;
  title: string;
  product_name: string;
  category_name: string;
  area_ids: string[];
  starts_at: Date | string;
  ends_at: Date | string;
  completed_chemist_ids: string[];
};
type DoctorRow = { id: string; completed_visit_stage: number; is_dispensing: boolean; has_whatsapp: boolean };

const isoOf = (value: Date | string) => new Date(value).toISOString();

/**
 * Step 4.5 read-only metadata for the offline visit forms, read through the MR's own RLS session:
 * - `products`: the active catalog with its competitor presets;
 * - `launchSurveys`: active surveys open today (IST) in the MR's Areas, with the chemists already surveyed;
 * - `doctors`: the visit stage, dispensing flag and WhatsApp presence of each territory doctor.
 */
export function morningBundleRoutes(deps: MorningBundleDeps): RouteSpec[] {
  const { sessions } = deps;

  const bundle: RequestHandler = async (req, res) => {
    const { userId, role } = authOf(req);
    const body = await sessions.withSession(userId, role, async (client): Promise<MorningBundleResponse> => {
      const { rows: products } = await client.query<ProductRow>(
        `SELECT p.id, p.name, p.category, p.default_competitors,
                p.product_code, p.dosage_form, p.therapy_area, p.secondary_therapy_areas,
                p.composition, p.tagline, p.highlights, p.indications, p.specialty_pitches,
                p.usage_directions, p.image_url, p.display_order
         FROM public.products AS p
         WHERE p.is_active
         ORDER BY p.display_order, p.name, p.packaging, p.id
         LIMIT $1`,
        [PRODUCTS_MAX],
      );
      const { rows: surveys } = await client.query<SurveyRow>(
        `WITH mine AS (SELECT a::text AS area_id FROM app.my_area_ids() AS a)
         SELECT s.id, s.title, s.product_name, s.category_name, s.starts_at, s.ends_at,
                ARRAY(SELECT x FROM jsonb_array_elements_text(s.area_ids) AS x WHERE x IN (SELECT area_id FROM mine) ORDER BY x) AS area_ids,
                ARRAY(SELECT r.chemist_id::text FROM public.chemist_survey_responses AS r WHERE r.survey_id = s.id ORDER BY r.chemist_id) AS completed_chemist_ids
         FROM public.launch_surveys AS s
         WHERE s.is_active
           AND s.ends_at > now()
           AND s.starts_at < ((date_trunc('day', now() AT TIME ZONE 'Asia/Kolkata') + interval '1 day') AT TIME ZONE 'Asia/Kolkata')
           AND EXISTS (SELECT 1 FROM jsonb_array_elements_text(s.area_ids) AS x WHERE x IN (SELECT area_id FROM mine))
         ORDER BY s.ends_at, s.id
         LIMIT $1`,
        [SURVEYS_MAX],
      );
      // Same rule as effectiveCompletedStage: a doctor at 8 whose Visit 9 was disputed VISIT9_DISPUTE_CAP times is
      // reported at 9 so the phone moves on to Visit 10; doctors.completed_visit_stage itself stays 8.
      const { rows: doctors } = await client.query<DoctorRow>(
        `SELECT d.id,
                CASE WHEN d.completed_visit_stage = 8 AND coalesce(v9.disputes, 0) >= $2 THEN 9 ELSE d.completed_visit_stage END
                  AS completed_visit_stage,
                d.is_dispensing, nullif(btrim(d.whatsapp_number), '') IS NOT NULL AS has_whatsapp
         FROM public.doctors AS d
         LEFT JOIN (
           SELECT l.doctor_id, count(*)::int AS disputes
           FROM public.doctor_visit_logs AS l
           WHERE l.outcome = 'MET' AND l.visit_stage = 9 AND l.visit9_agrees_profile = false AND NOT l.is_quarantined
           GROUP BY l.doctor_id
         ) AS v9 ON v9.doctor_id = d.id
         WHERE d.status = 'ACTIVE' AND d.micro_area_id IN (SELECT app.my_micro_area_ids())
         ORDER BY d.id
         LIMIT $1`,
        [DOCTORS_MAX, VISIT9_DISPUTE_CAP],
      );

      return {
        products: products.map((p) => ({
          id: p.id,
          name: p.name,
          category: p.category,
          defaultCompetitors: readStringList(p.default_competitors),
          productCode: p.product_code,
          dosageForm: p.dosage_form,
          therapyArea: p.therapy_area,
          secondaryTherapyAreas: readStringList(p.secondary_therapy_areas),
          composition: p.composition,
          tagline: p.tagline,
          highlights: readStringList(p.highlights),
          indications: readStringList(p.indications),
          specialtyPitches: readSpecialtyPitches(p.specialty_pitches),
          usageDirections: p.usage_directions,
          imageUrl: p.image_url,
          displayOrder: readDisplayOrder(p.display_order),
        })),
        launchSurveys: surveys.map((s) => ({
          id: s.id,
          title: s.title,
          productName: s.product_name,
          categoryName: s.category_name,
          areaIds: s.area_ids,
          startsAt: isoOf(s.starts_at),
          endsAt: isoOf(s.ends_at),
          completedChemistIds: s.completed_chemist_ids,
        })),
        doctors: Object.fromEntries(
          doctors.map((d) => [
            d.id,
            { completedVisitStage: d.completed_visit_stage, isDispensingDoctor: d.is_dispensing, hasWhatsappNumber: d.has_whatsapp },
          ]),
        ),
      };
    });
    res.status(200).json(body);
  };

  return [{ method: "get", path: "/api/morning-bundle", access: { kind: "protected", roles: MR_ONLY }, handlers: [bundle] }];
}

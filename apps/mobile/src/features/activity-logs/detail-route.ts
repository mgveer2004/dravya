import { z } from "zod";
import type { PressGate } from "../../utils/press-gate";
import { typeLabel, type RecapTarget } from "./screen-model";

export const ACTIVITY_LOG_DETAIL_PATHNAME = "/(mr)/activity-log-detail";

export type DetailEntityType = "DOCTOR" | "CHEMIST";

export type DetailParams = { entityType: DetailEntityType; entityId: string; name: string; microAreaName?: string };

/**
 * Full-screen Activity Log of one doctor / chemist. `name` and `microAreaName` only paint the header instantly; the page
 * always re-reads the entity itself.
 */
export function activityLogDetailHref(target: RecapTarget) {
  const params: DetailParams = { entityType: target.kind === "doctor" ? "DOCTOR" : "CHEMIST", entityId: target.id, name: target.name };
  if (target.microAreaName) params.microAreaName = target.microAreaName;
  return { pathname: ACTIVITY_LOG_DETAIL_PATHNAME, params } as const;
}

export type ActivityLogDetailHref = ReturnType<typeof activityLogDetailHref>;

type RawParams = Record<string, string | string[] | undefined>;

const single = (value: string | string[] | undefined): string | null => {
  const text = (Array.isArray(value) ? value[0] : value)?.trim();
  return text ? text : null;
};

const EntityIdSchema = z.uuid();

/** The route params as a recap target; null for a malformed link (unknown type or a non-uuid id). */
export function parseDetailParams(params: RawParams): RecapTarget | null {
  const type = single(params.entityType);
  const id = single(params.entityId);
  if ((type !== "DOCTOR" && type !== "CHEMIST") || !EntityIdSchema.safeParse(id).success) return null;
  const kind = type === "DOCTOR" ? "doctor" : "chemist";
  return { kind, id: id as string, name: single(params.name) ?? typeLabel(kind), microAreaName: single(params.microAreaName) };
}

/** Pushes at most one detail page per gate window (a double tap never stacks two). */
export const guardedDetailOpener =
  (push: (href: ActivityLogDetailHref) => void, gate: PressGate) =>
  (target: RecapTarget): boolean =>
    gate.run(() => push(activityLogDetailHref(target)));

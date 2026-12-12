import type { PressGate } from "../../utils/press-gate";

export type ProfileTarget = { type: "doctor" | "chemist"; id: string };

/** Full-page profile routes: Stack screens above the tab bar (no tab redirect; back returns to where the MR came from). */
export const profileHref = (target: ProfileTarget) =>
  ({ pathname: target.type === "doctor" ? "/(mr)/doctor/[id]" : "/(mr)/chemist/[id]", params: { id: target.id } }) as const;

export type ProfileHref = ReturnType<typeof profileHref>;

/** A profile opener that pushes at most one screen per gate window (a double tap never stacks two profiles). */
export const guardedProfileOpener =
  (push: (href: ProfileHref) => void, gate: PressGate) =>
  (target: ProfileTarget): boolean =>
    gate.run(() => push(profileHref(target)));

export type QuickActionDots = {
  /** Crimson attention dot on the My Planner icon badge. */
  planner: boolean;
  /** Crimson attention dot on the EOD Reports icon badge. */
  eod: boolean;
};

export type QuickActionDotInput = {
  /** Whether the personal planner has an event today. */
  plannerHasEvent: boolean;
  /** Whether today's EOD report is still pending (a route exists and has not been closed / submitted). */
  eodPending: boolean;
};

/** Which Quick Action tiles earn the surgical crimson dot. Pure so it is unit-tested without rendering. */
export function resolveQuickActionDots({ plannerHasEvent, eodPending }: QuickActionDotInput): QuickActionDots {
  return { planner: plannerHasEvent === true, eod: eodPending === true };
}

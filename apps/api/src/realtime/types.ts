import type { BellCardCreated, DevicePlatform, FieldAlertItem, LiveMapPin, PingKind } from "@dravya/shared";

/**
 * The in-memory live position of one MR (TRD §4.3 `Map<userId, PositionState>`, ~55 entries).
 * Hydrated from `location_pings WHERE is_latest = true` on boot, then moved forward only by committed sync batches.
 */
export type PositionState = {
  mrUserId: string;
  mrName: string;
  asmUserId: string | null;
  routePlanId: string | null;
  pingKind: PingKind;
  latitude: number;
  longitude: number;
  accuracyMeters: number;
  batteryPercent: number | null;
  networkStatus: string | null;
  platform: DevicePlatform;
  /** Device GNSS fix time (never server clock). The newest one wins, so a late offline batch cannot move the pin back. */
  occurredAtMs: number;
  recordedAtMs: number;
  syncLagSeconds: number | null;
  /** Server receipt time of the latest ping / heartbeat of this MR ("last seen"). Drives the STALE tag. */
  lastSeenAtMs: number;
  /** Distance between the latest fix and the one before it (drives the MOVING tag). */
  movedMeters: number;
  /** End Route was tapped today. */
  routeEnded: boolean;
  /** One of today's stops is ARRIVED. */
  atStop: boolean;
};

/** One row of `location_pings WHERE is_latest = true` plus today's route state (read inside a DB transaction). */
export type MrLiveSnapshot = {
  mrUserId: string;
  mrName: string;
  asmUserId: string | null;
  routePlanId: string | null;
  pingKind: PingKind;
  latitude: number;
  longitude: number;
  accuracyMeters: number;
  batteryPercent: number | null;
  networkStatus: string | null;
  platform: DevicePlatform;
  occurredAtMs: number;
  recordedAtMs: number;
  syncLagSeconds: number | null;
  /** The ping before the latest one, to tell MOVING (>= 20 m) from IDLE. */
  previous: { latitude: number; longitude: number } | null;
  routeEnded: boolean;
  atStop: boolean;
};

/** Runtime thresholds from `system_settings` (defaults match the seeded Master Guide values). */
export type LiveThresholds = {
  staleAndroidMin: number;
  staleIosMin: number;
  movingMeters: number;
};

/** What a committed request produced; handed to the hub only after COMMIT. */
export type LivePublication = {
  position?: MrLiveSnapshot | undefined;
  alerts: FieldAlertItem[];
  cards: BellCardCreated[];
};

export type LiveEvent =
  | { kind: "position"; mrUserId: string; pin: LiveMapPin }
  | { kind: "alert"; mrUserId: string; alert: FieldAlertItem }
  | { kind: "bell_card"; mrUserId: string; card: BellCardCreated };

/** Collected by sync / End Route handlers while their transaction is open. */
export type FieldEffects = {
  /** A new `location_pings` row was written (a replay writes nothing). */
  pingWritten: boolean;
  /** A target / stop changed, so the AT_STOP tag may have changed. */
  liveTouched: boolean;
  /** Ids of newly inserted RED / YELLOW alerts (DLP incidents are never pushed). */
  alertIds: string[];
  cards: BellCardCreated[];
  /** Ad-hoc stops this request really created; the direct ASM is notified after COMMIT. */
  adHocStops: Array<{ routeId: string; stopId: string }>;
};

export const newEffects = (): FieldEffects => ({ pingWritten: false, liveTouched: false, alertIds: [], cards: [], adHocStops: [] });

export type EffectsMark = { pingWritten: boolean; liveTouched: boolean; alerts: number; cards: number; adHocStops: number };

/** A rolled-back savepoint must not leave phantom notifications behind. */
export const markEffects = (e: FieldEffects): EffectsMark => ({
  pingWritten: e.pingWritten,
  liveTouched: e.liveTouched,
  alerts: e.alertIds.length,
  cards: e.cards.length,
  adHocStops: e.adHocStops.length,
});

export function restoreEffects(e: FieldEffects, mark: EffectsMark): void {
  e.pingWritten = mark.pingWritten;
  e.liveTouched = mark.liveTouched;
  e.alertIds.length = mark.alerts;
  e.cards.length = mark.cards;
  e.adHocStops.length = mark.adHocStops;
}

/** The only thing request handlers know about the realtime layer. */
export type LivePublisher = { publish(publication: LivePublication): void };

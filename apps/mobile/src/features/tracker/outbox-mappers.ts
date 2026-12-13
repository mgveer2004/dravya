import type { DevicePlatform } from "@dravya/shared";
import type { NewOutboxItem } from "../../storage/outbox";
import type { TrackerEvent } from "./types";

/** Upper bound of every distance / accuracy field in the sync payload schemas. */
const PAYLOAD_METERS_MAX = 100_000;

const iso = (ms: number) => new Date(ms).toISOString();
const meters = (value: number) => Math.min(PAYLOAD_METERS_MAX, Math.round(value * 10) / 10);
const gpsFix = (fix: { lat: number; lng: number; accuracyM: number }) => ({
  latitude: fix.lat,
  longitude: fix.lng,
  accuracy_meters: meters(fix.accuracyM),
});

/**
 * The POST /api/sync/batch item for a tracker event, or null for UI-only events. RED_ALERT is UI-only: the server
 * raises the Red Alert itself when it records the LEFT_WITHOUT_SUBMIT item.
 */
export function trackerEventToOutboxItem(event: TrackerEvent): NewOutboxItem | null {
  switch (event.type) {
    case "LOCATION_PING":
      return {
        event_type: "LOCATION_PING",
        occurred_at: iso(event.atMs),
        payload: { route_plan_id: event.routePlanId, ...gpsFix(event.fix), platform: event.platform },
      };
    case "YELLOW_ALERT":
      return {
        event_type: "YELLOW_ALERT",
        occurred_at: iso(event.atMs),
        payload: {
          route_stop_target_id: event.entityId,
          gray_zone_started_at: iso(event.grayZoneStartedAtMs),
          ...(event.distanceM !== null ? { distance_meters: meters(event.distanceM) } : {}),
          ...(event.fix ? { fix: gpsFix(event.fix) } : {}),
        },
      };
    case "LEFT_WITHOUT_SUBMIT":
      return {
        event_type: "LEFT_WITHOUT_SUBMIT",
        occurred_at: iso(event.atMs),
        payload: {
          route_stop_target_id: event.entityId,
          ...(event.arrivedAtMs !== null ? { arrived_at: iso(event.arrivedAtMs) } : {}),
          ...(event.distanceM !== null ? { distance_meters: meters(event.distanceM) } : {}),
          ...(event.fix ? { departure_fix: gpsFix(event.fix) } : {}),
        },
      };
    case "MR_DIVERTED":
      return {
        event_type: "MR_DIVERTED",
        occurred_at: iso(event.atMs),
        payload: { route_stop_target_id: event.entityId, divert_reason: event.reason },
      };
    case "EOD_AUTO_DIVERT":
      return { event_type: "EOD_AUTO_DIVERT", occurred_at: iso(event.atMs), payload: { route_stop_target_id: event.entityId } };
    default:
      return null;
  }
}

export type HeartbeatReading = {
  routePlanId: string;
  platform: DevicePlatform;
  fix: { lat: number; lng: number; accuracyM: number; timestampMs: number };
  batteryPercent: number | null;
  online: boolean;
};

/** The route heartbeat (Master Guide §2): the cached / low-power point plus battery and network, stamped at the fix time. */
export function heartbeatToOutboxItem(reading: HeartbeatReading): NewOutboxItem {
  const battery = reading.batteryPercent;
  return {
    event_type: "LOCATION_HEARTBEAT",
    occurred_at: iso(reading.fix.timestampMs),
    payload: {
      route_plan_id: reading.routePlanId,
      ...gpsFix(reading.fix),
      ...(battery !== null && Number.isFinite(battery) ? { battery_percent: Math.min(100, Math.max(0, Math.round(battery))) } : {}),
      network_status: reading.online ? "ONLINE" : "OFFLINE",
      platform: reading.platform,
    },
  };
}

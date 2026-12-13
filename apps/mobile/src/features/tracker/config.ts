import type { DevicePlatform } from "@dravya/shared";
import type { PinKind } from "./types";

/** Live Route Tracker thresholds (Master Guide settings table). Every comparison in the engine reads one of these. */
export type TrackerConfig = {
  arrivalRadiusAndroidM: number;
  arrivalRadiusIosM: number;
  doorstepRadiusM: number;
  doorstepDwellSec: number;
  yellowZoneMinutes: number;
  leaveRadiusM: number;
  leaveDurationSec: number;
  accuracyBarM: number;
  watermarkExpiryFrontDoorM: number;
  watermarkExpiryChemistM: number;
  watermarkExpiryMainGateM: number;
  sniperPingTimeoutSec: number;
  heartbeatAndroidMin: number;
  heartbeatIosMin: number;
  trackingDistanceFilterM: number;
};

/** Seed values of system_settings; used until GET /api/tracking-settings has been cached on the device. */
export const DEFAULT_TRACKER_CONFIG: Readonly<TrackerConfig> = Object.freeze({
  arrivalRadiusAndroidM: 120,
  arrivalRadiusIosM: 200,
  doorstepRadiusM: 50,
  doorstepDwellSec: 60,
  yellowZoneMinutes: 30,
  leaveRadiusM: 250,
  leaveDurationSec: 60,
  accuracyBarM: 20,
  watermarkExpiryFrontDoorM: 100,
  watermarkExpiryChemistM: 100,
  watermarkExpiryMainGateM: 250,
  sniperPingTimeoutSec: 10,
  heartbeatAndroidMin: 5,
  heartbeatIosMin: 15,
  trackingDistanceFilterM: 20,
});

/**
 * Sanity cap, not a business threshold: a fix vaguer than this is a cell-tower blob and can neither mark a stop
 * ARRIVED nor start a doorstep dwell. Ordinary 20–100m urban GPS still does both.
 */
export const MAX_COARSE_ACCURACY_M = 100;

/** system_settings.key for each threshold. */
export const TRACKER_SETTING_KEYS: Readonly<Record<keyof TrackerConfig, string>> = Object.freeze({
  arrivalRadiusAndroidM: "arrival_radius_android_m",
  arrivalRadiusIosM: "arrival_radius_ios_m",
  doorstepRadiusM: "doorstep_radius_m",
  doorstepDwellSec: "doorstep_dwell_sec",
  yellowZoneMinutes: "yellow_alert_minutes",
  leaveRadiusM: "leave_radius_m",
  leaveDurationSec: "leave_dwell_sec",
  accuracyBarM: "gps_accuracy_max_m",
  watermarkExpiryFrontDoorM: "watermark_expiry_front_door_m",
  watermarkExpiryChemistM: "watermark_expiry_chemist_m",
  watermarkExpiryMainGateM: "watermark_expiry_main_gate_m",
  sniperPingTimeoutSec: "sniper_ping_timeout_sec",
  heartbeatAndroidMin: "heartbeat_android_min",
  heartbeatIosMin: "heartbeat_ios_min",
  trackingDistanceFilterM: "tracking_distance_filter_m",
});

const isUsableThreshold = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value > 0;

/** Overlays cached system_settings values on the defaults; a missing or malformed value keeps its default. */
export function trackerConfigFromSettings(values: Readonly<Record<string, unknown>>): TrackerConfig {
  const config: TrackerConfig = { ...DEFAULT_TRACKER_CONFIG };
  for (const field of Object.keys(TRACKER_SETTING_KEYS) as (keyof TrackerConfig)[]) {
    const value = values[TRACKER_SETTING_KEYS[field]];
    if (isUsableThreshold(value)) config[field] = value;
  }
  return config;
}

export const arrivalRadiusM = (config: TrackerConfig, platform: DevicePlatform): number =>
  platform === "IOS" ? config.arrivalRadiusIosM : config.arrivalRadiusAndroidM;

export function watermarkExpiryM(config: TrackerConfig, kind: PinKind): number {
  switch (kind) {
    case "MAIN_GATE":
      return config.watermarkExpiryMainGateM;
    case "CHEMIST":
      return config.watermarkExpiryChemistM;
    case "FRONT_DOOR":
      return config.watermarkExpiryFrontDoorM;
  }
}

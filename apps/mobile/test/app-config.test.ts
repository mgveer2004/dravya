import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import createConfig from "../app.config";

const original = { android: process.env.GOOGLE_MAPS_API_KEY, ios: process.env.GOOGLE_MAPS_IOS_API_KEY };

afterEach(() => {
  for (const [key, value] of [["GOOGLE_MAPS_API_KEY", original.android], ["GOOGLE_MAPS_IOS_API_KEY", original.ios]] as const) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

const mapsPlugin = (config: ReturnType<typeof createConfig>) =>
  (config.plugins ?? []).find((plugin) => Array.isArray(plugin) && plugin[0] === "react-native-maps") as [string, { androidGoogleMapsApiKey: string; iosGoogleMapsApiKey: string }] | undefined;

describe("app.config.ts (react-native-maps)", () => {
  it("injects the Google Maps keys from the environment at prebuild time", () => {
    process.env.GOOGLE_MAPS_API_KEY = "android-key-from-env";
    process.env.GOOGLE_MAPS_IOS_API_KEY = "ios-key-from-env";
    const config = createConfig({ config: { name: "Dravya", slug: "dravya", plugins: ["expo-router"] } } as never);
    assert.deepEqual(mapsPlugin(config)?.[1], { androidGoogleMapsApiKey: "android-key-from-env", iosGoogleMapsApiKey: "ios-key-from-env" });
    assert.ok(config.plugins?.includes("expo-router"), "existing plugins from app.json are kept");
    assert.equal(config.extra?.googleMapsAndroidConfigured, true);
    assert.equal(config.extra?.googleMapsIosConfigured, true);
    assert.ok(!JSON.stringify(config.extra).includes("key-from-env"), "only booleans reach the JS bundle, never the keys");
  });

  it("falls back to empty keys (never a hardcoded secret) when the env is unset", () => {
    delete process.env.GOOGLE_MAPS_API_KEY;
    delete process.env.GOOGLE_MAPS_IOS_API_KEY;
    const config = createConfig({ config: { name: "Dravya", slug: "dravya" } } as never);
    assert.deepEqual(mapsPlugin(config)?.[1], { androidGoogleMapsApiKey: "", iosGoogleMapsApiKey: "" });
    assert.equal(config.extra?.googleMapsAndroidConfigured, false);
    assert.equal(config.extra?.googleMapsIosConfigured, false);
  });

  it("treats a whitespace-only key as missing", () => {
    process.env.GOOGLE_MAPS_API_KEY = "   ";
    const config = createConfig({ config: { name: "Dravya", slug: "dravya" } } as never);
    assert.equal(mapsPlugin(config)?.[1].androidGoogleMapsApiKey, "");
    assert.equal(config.extra?.googleMapsAndroidConfigured, false);
  });

  it("preserves every native setting from app.json", async () => {
    const { default: appJson } = (await import("../app.json", { with: { type: "json" } })) as { default: { expo: Record<string, unknown> } };
    process.env.GOOGLE_MAPS_API_KEY = "k";
    const config = createConfig({ config: appJson.expo } as never);
    const { plugins: staticPlugins, ...staticRest } = appJson.expo as { plugins: unknown[] };
    for (const [key, value] of Object.entries(staticRest)) assert.deepEqual(config[key as keyof typeof config], value, key);
    assert.deepEqual(config.plugins?.slice(0, staticPlugins.length), staticPlugins);
    assert.equal(config.android?.package, "in.dravya.app");
    assert.ok(config.plugins?.some((p) => Array.isArray(p) && p[0] === "expo-sqlite" && (p[1] as { useSQLCipher?: boolean }).useSQLCipher === true));
  });
});

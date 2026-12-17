import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { resolveAppVersion } from "../src/utils/app-version";

const readJson = (relative: string) => JSON.parse(readFileSync(new URL(relative, import.meta.url), "utf8")) as Record<string, unknown>;

describe("Profile App Version", () => {
  it("takes the first real version in priority order", () => {
    assert.equal(resolveAppVersion(["1.2.0", "1.0.0"]), "1.2.0");
    assert.equal(resolveAppVersion([undefined, null, "1.0.0"]), "1.0.0");
  });

  it("never shows the 0.0.0 template placeholder or a blank string", () => {
    assert.equal(resolveAppVersion(["0.0.0", "  ", "1.0.0"]), "1.0.0");
    assert.equal(resolveAppVersion(["0.0.0", null]), null);
    assert.equal(resolveAppVersion([]), null);
  });

  it("app.json and package.json carry the same real version", () => {
    const app = readJson("../app.json") as { expo: { version: string } };
    const pkg = readJson("../package.json") as { version: string };
    assert.notEqual(app.expo.version, "0.0.0");
    assert.equal(app.expo.version, pkg.version);
    assert.equal(resolveAppVersion([app.expo.version, pkg.version]), app.expo.version);
  });

  it("the Profile screen reads the resolved version and opens the Sync Status sheet from its row", () => {
    const profile = readFileSync(new URL("../src/app/(mr)/(tabs)/profile.tsx", import.meta.url), "utf8");
    assert.match(profile, /appVersion/);
    assert.doesNotMatch(profile, /nativeApplicationVersion/);
    assert.match(profile, /<SyncStatusSheet/);
    assert.match(profile, /onPress=\{\(\) => setSyncOpen\(true\)\}/);
  });
});

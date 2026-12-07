import type { Role } from "@dravya/shared";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { APP_ROUTES, resolveAppRoute, type GateState } from "../src/session/onboarding-gate";

type Authed = Extract<GateState, { phase: "authenticated" }>;

const ready = (overrides: Partial<Authed> = {}): Authed => ({
  phase: "authenticated",
  role: "MR",
  mustChangePassword: false,
  dpdpAccepted: true,
  location: { foreground: true, background: true },
  platform: "android",
  batteryGuideCompleted: true,
  ...overrides,
});

describe("resolveAppRoute", () => {
  it("shows the splash while hydrating", () => {
    assert.equal(resolveAppRoute({ phase: "hydrating" }), APP_ROUTES.loading);
  });

  it("routes signed-out users to login, or to the web-only notice right after a role block", () => {
    assert.equal(resolveAppRoute({ phase: "unauthenticated", blockedWebRole: false }), APP_ROUTES.login);
    assert.equal(resolveAppRoute({ phase: "unauthenticated", blockedWebRole: true }), APP_ROUTES.webOnlyRole);
  });

  for (const role of ["RBM", "SENIOR_MANAGER", "CEO"] as const satisfies readonly Role[]) {
    it(`blocks ${role} before any other gate, even with a pending password change`, () => {
      assert.equal(resolveAppRoute(ready({ role, mustChangePassword: true, dpdpAccepted: false })), APP_ROUTES.webOnlyRole);
    });
  }

  it("requires the temporary password change before DPDP, location and battery", () => {
    const state = ready({ mustChangePassword: true, dpdpAccepted: false, location: { foreground: false, background: false }, batteryGuideCompleted: false });
    assert.equal(resolveAppRoute(state), APP_ROUTES.changePassword);
  });

  it("requires the DPDP notice before location", () => {
    assert.equal(resolveAppRoute(ready({ dpdpAccepted: false, location: { foreground: false, background: false } })), APP_ROUTES.dpdpConsent);
  });

  it("waits (splash) while the location permission is still being read", () => {
    assert.equal(resolveAppRoute(ready({ location: null })), APP_ROUTES.loading);
  });

  it("requires both foreground and background location", () => {
    assert.equal(resolveAppRoute(ready({ location: { foreground: false, background: false } })), APP_ROUTES.locationPermission);
    assert.equal(resolveAppRoute(ready({ location: { foreground: true, background: false } })), APP_ROUTES.locationPermission);
  });

  it("shows the battery guide on Android until completed, and skips it on iOS", () => {
    assert.equal(resolveAppRoute(ready({ platform: "android", batteryGuideCompleted: false })), APP_ROUTES.batteryGuide);
    assert.equal(resolveAppRoute(ready({ platform: "ios", batteryGuideCompleted: false })), APP_ROUTES.mrHome);
  });

  it("lands MR on /(mr) and ASM on /(asm) once every gate passes", () => {
    assert.equal(resolveAppRoute(ready({ role: "MR" })), APP_ROUTES.mrHome);
    assert.equal(resolveAppRoute(ready({ role: "ASM" })), APP_ROUTES.asmHome);
    assert.equal(resolveAppRoute(ready({ role: "ASM", platform: "ios", batteryGuideCompleted: false })), APP_ROUTES.asmHome);
  });
});

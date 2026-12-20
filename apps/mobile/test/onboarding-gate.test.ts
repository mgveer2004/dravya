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

  it("walks an MR through DPDP, background location and the Android battery guide in order", () => {
    const fresh = { role: "MR", dpdpAccepted: false, location: { foreground: false, background: false }, batteryGuideCompleted: false } as const;
    assert.equal(resolveAppRoute(ready(fresh)), APP_ROUTES.dpdpConsent);
    assert.equal(resolveAppRoute(ready({ ...fresh, dpdpAccepted: true })), APP_ROUTES.locationPermission);
    assert.equal(resolveAppRoute(ready({ ...fresh, dpdpAccepted: true, location: { foreground: true, background: false } })), APP_ROUTES.locationPermission);
    assert.equal(resolveAppRoute(ready({ ...fresh, dpdpAccepted: true, location: { foreground: true, background: true } })), APP_ROUTES.batteryGuide);
    assert.equal(
      resolveAppRoute(ready({ ...fresh, dpdpAccepted: true, location: { foreground: true, background: true }, batteryGuideCompleted: true })),
      APP_ROUTES.mrHome,
    );
  });

  it("still forces an ASM through the temporary password change, then the DPDP notice", () => {
    const fresh = { role: "ASM", mustChangePassword: true, dpdpAccepted: false, location: { foreground: false, background: false }, batteryGuideCompleted: false } as const;
    assert.equal(resolveAppRoute(ready(fresh)), APP_ROUTES.changePassword);
    assert.equal(resolveAppRoute(ready({ ...fresh, mustChangePassword: false })), APP_ROUTES.dpdpConsent);
  });

  it("skips background location and the battery guide for an ASM, straight into the ASM app", () => {
    const afterDpdp = { role: "ASM", mustChangePassword: false, dpdpAccepted: true } as const;
    assert.equal(resolveAppRoute(ready({ ...afterDpdp, location: { foreground: false, background: false }, batteryGuideCompleted: false })), APP_ROUTES.asmHome);
    assert.equal(resolveAppRoute(ready({ ...afterDpdp, location: { foreground: true, background: false } })), APP_ROUTES.asmHome);
    assert.equal(resolveAppRoute(ready({ ...afterDpdp, platform: "android", batteryGuideCompleted: false })), APP_ROUTES.asmHome);
    assert.equal(resolveAppRoute(ready({ ...afterDpdp, location: null })), APP_ROUTES.asmHome, "an unread location permission never holds an ASM on the splash");
  });
});

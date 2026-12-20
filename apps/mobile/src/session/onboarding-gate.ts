import type { Role } from "@dravya/shared";

/** Roles that may only use the web dashboard; a mobile sign-in is revoked and wiped. */
export const WEB_ONLY_ROLES: ReadonlySet<Role> = new Set<Role>(["RBM", "SENIOR_MANAGER", "CEO"]);
export const MOBILE_ROLES = ["MR", "ASM"] as const;
export type MobileRole = (typeof MOBILE_ROLES)[number];

export function isMobileRole(role: Role): role is MobileRole {
  return (MOBILE_ROLES as readonly Role[]).includes(role);
}

export const APP_ROUTES = {
  loading: "loading",
  login: "/(auth)/login",
  webOnlyRole: "/(auth)/web-only-role",
  changePassword: "/(onboarding)/change-password",
  dpdpConsent: "/(onboarding)/dpdp-consent",
  locationPermission: "/(onboarding)/location-permission",
  batteryGuide: "/(onboarding)/battery-guide",
  mrHome: "/(mr)",
  asmHome: "/(asm)",
} as const;
export type AppRoute = (typeof APP_ROUTES)[keyof typeof APP_ROUTES];

export type LocationGrant = { foreground: boolean; background: boolean };

export type GateState =
  | { phase: "hydrating" }
  | { phase: "unauthenticated"; blockedWebRole: boolean }
  | {
      phase: "authenticated";
      role: Role;
      mustChangePassword: boolean;
      dpdpAccepted: boolean;
      /** null while the OS permission check has not completed yet. */
      location: LocationGrant | null;
      platform: "android" | "ios";
      batteryGuideCompleted: boolean;
    };

/**
 * The single source of truth for where the app may be. Order is the non-bypassable gate priority:
 * hydrate → sign in → web-only role block → temporary password → DPDP notice → always-on location →
 * Android battery guide → role home. Location and the battery guide exist for MR field tracking only; an ASM goes
 * straight from the DPDP notice to the ASM app.
 */
export function resolveAppRoute(state: GateState): AppRoute {
  if (state.phase === "hydrating") return APP_ROUTES.loading;
  if (state.phase === "unauthenticated") return state.blockedWebRole ? APP_ROUTES.webOnlyRole : APP_ROUTES.login;

  if (WEB_ONLY_ROLES.has(state.role) || !isMobileRole(state.role)) return APP_ROUTES.webOnlyRole;
  if (state.mustChangePassword) return APP_ROUTES.changePassword;
  if (!state.dpdpAccepted) return APP_ROUTES.dpdpConsent;
  if (state.role !== "MR") return APP_ROUTES.asmHome;
  if (state.location === null) return APP_ROUTES.loading;
  if (!state.location.foreground || !state.location.background) return APP_ROUTES.locationPermission;
  if (state.platform === "android" && !state.batteryGuideCompleted) return APP_ROUTES.batteryGuide;
  return APP_ROUTES.mrHome;
}

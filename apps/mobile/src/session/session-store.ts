import type { MeBootstrapResponse, SafeUser } from "@dravya/shared";
import type { GateState, LocationGrant } from "./onboarding-gate";

/** Message shown on the login screen after the app signed the user out on its own. */
export type LoginBanner = "ACCOUNT_SUSPENDED" | "ACCOUNT_EXITED" | "SESSION_EXPIRED" | "SIGNED_OUT" | "OFFLINE_NO_CACHE";

export type SessionState = {
  phase: GateState["phase"];
  authUser: SafeUser | null;
  bootstrap: MeBootstrapResponse | null;
  /** True when the profile came from the encrypted on-device snapshot because the API was unreachable. */
  fromOfflineCache: boolean;
  dpdpAccepted: boolean;
  batteryGuideCompleted: boolean;
  location: LocationGrant | null;
  blockedWebRole: boolean;
  banner: LoginBanner | null;
  pendingOutboxCount: number;
  /** Rows the server rejected for good (VALIDATION_FAILED and other non-retryable codes). These are not "pending". */
  failedOutboxCount: number;
  /** `last_error` of the newest failed row, so the sync pill can name VALIDATION_FAILED instead of saying Synced. */
  failedOutboxCode: string | null;
};

export const INITIAL_SESSION_STATE: SessionState = {
  phase: "hydrating",
  authUser: null,
  bootstrap: null,
  fromOfflineCache: false,
  dpdpAccepted: false,
  batteryGuideCompleted: false,
  location: null,
  blockedWebRole: false,
  banner: null,
  pendingOutboxCount: 0,
  failedOutboxCount: 0,
  failedOutboxCode: null,
};

export const SIGNED_OUT_STATE: SessionState = { ...INITIAL_SESSION_STATE, phase: "unauthenticated" };

type Listener = () => void;

export function createSessionStore(initial: SessionState = INITIAL_SESSION_STATE) {
  let state = initial;
  const listeners = new Set<Listener>();
  const emit = () => listeners.forEach((listener) => listener());

  return {
    getState: () => state,
    subscribe(listener: Listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    set(next: SessionState) {
      state = next;
      emit();
    },
    patch(partial: Partial<SessionState>) {
      state = { ...state, ...partial };
      emit();
    },
  };
}

export type SessionStore = ReturnType<typeof createSessionStore>;

export function toGateState(state: SessionState, platform: "android" | "ios"): GateState {
  if (state.phase === "hydrating") return { phase: "hydrating" };
  if (state.phase === "unauthenticated" || !state.authUser) {
    return { phase: "unauthenticated", blockedWebRole: state.blockedWebRole };
  }
  return {
    phase: "authenticated",
    role: state.authUser.role,
    mustChangePassword: state.authUser.must_change_password,
    dpdpAccepted: state.dpdpAccepted,
    location: state.location,
    platform,
    batteryGuideCompleted: state.batteryGuideCompleted,
  };
}

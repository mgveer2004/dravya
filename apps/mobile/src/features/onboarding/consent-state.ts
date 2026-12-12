/**
 * Pure state machine for the Terms & Location Consent modal. The checkbox state survives switching between the
 * compact consent view and the full Terms reader, and "I Agree" is only possible once it is checked and nothing is
 * being saved.
 */

export type ConsentView = "consent" | "reader";

export type ConsentState = {
  view: ConsentView;
  checked: boolean;
  saving: boolean;
  error: string | null;
};

export type ConsentAction =
  | { type: "TOGGLE_CHECKED"; checked?: boolean }
  | { type: "OPEN_READER" }
  | { type: "CLOSE_READER" }
  | { type: "SAVE_STARTED" }
  | { type: "SAVE_FAILED"; message: string };

export const INITIAL_CONSENT_STATE: ConsentState = { view: "consent", checked: false, saving: false, error: null };

export function consentReducer(state: ConsentState, action: ConsentAction): ConsentState {
  switch (action.type) {
    case "TOGGLE_CHECKED":
      if (state.saving) return state;
      return { ...state, checked: action.checked ?? !state.checked, error: null };
    case "OPEN_READER":
      return state.saving ? state : { ...state, view: "reader" };
    case "CLOSE_READER":
      return { ...state, view: "consent" };
    case "SAVE_STARTED":
      return state.checked && !state.saving ? { ...state, saving: true, error: null } : state;
    case "SAVE_FAILED":
      return { ...state, saving: false, error: action.message };
    default:
      return state;
  }
}

/** "I Agree" is enabled (full opacity) only after the checkbox is ticked and while not saving. */
export function canAgree(state: ConsentState): boolean {
  return state.view === "consent" && state.checked && !state.saving;
}

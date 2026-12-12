import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { canAgree, consentReducer, INITIAL_CONSENT_STATE, type ConsentState } from "../src/features/onboarding/consent-state";
import { ACKNOWLEDGMENT_BULLETS, FULL_TERMS_SECTIONS, TERMS_VERSION } from "../src/features/onboarding/termsContent";

describe("consent modal state", () => {
  it("starts compact, unchecked and cannot agree", () => {
    assert.equal(INITIAL_CONSENT_STATE.view, "consent");
    assert.equal(canAgree(INITIAL_CONSENT_STATE), false);
  });

  it("enables I Agree only after the checkbox is checked", () => {
    const checked = consentReducer(INITIAL_CONSENT_STATE, { type: "TOGGLE_CHECKED" });
    assert.equal(checked.checked, true);
    assert.equal(canAgree(checked), true);
    assert.equal(canAgree(consentReducer(checked, { type: "TOGGLE_CHECKED" })), false);
  });

  it("preserves the checkbox when switching to the reader and back", () => {
    let state: ConsentState = consentReducer(INITIAL_CONSENT_STATE, { type: "TOGGLE_CHECKED", checked: true });
    state = consentReducer(state, { type: "OPEN_READER" });
    assert.equal(state.view, "reader");
    assert.equal(state.checked, true);
    assert.equal(canAgree(state), false, "cannot agree from inside the reader");
    state = consentReducer(state, { type: "CLOSE_READER" });
    assert.equal(state.view, "consent");
    assert.equal(state.checked, true);
    assert.equal(canAgree(state), true);
  });

  it("only starts saving when checked, and ignores further input while saving", () => {
    assert.equal(consentReducer(INITIAL_CONSENT_STATE, { type: "SAVE_STARTED" }).saving, false);
    const checked = consentReducer(INITIAL_CONSENT_STATE, { type: "TOGGLE_CHECKED", checked: true });
    const saving = consentReducer(checked, { type: "SAVE_STARTED" });
    assert.equal(saving.saving, true);
    assert.equal(canAgree(saving), false);
    assert.equal(consentReducer(saving, { type: "TOGGLE_CHECKED" }).checked, true);
    assert.equal(consentReducer(saving, { type: "OPEN_READER" }).view, "consent");
  });

  it("surfaces a save failure and lets the user retry", () => {
    let state = consentReducer(INITIAL_CONSENT_STATE, { type: "TOGGLE_CHECKED", checked: true });
    state = consentReducer(state, { type: "SAVE_STARTED" });
    state = consentReducer(state, { type: "SAVE_FAILED", message: "nope" });
    assert.equal(state.saving, false);
    assert.equal(state.error, "nope");
    assert.equal(canAgree(state), true);
  });
});

describe("terms content", () => {
  it("has version 1.0, four acknowledgment bullets and 15 ordered sections", () => {
    assert.equal(TERMS_VERSION, "1.0");
    assert.equal(ACKNOWLEDGMENT_BULLETS.length, 4);
    assert.deepEqual(
      FULL_TERMS_SECTIONS.map((s) => s.number),
      Array.from({ length: 15 }, (_, i) => i + 1),
    );
    for (const section of FULL_TERMS_SECTIONS) assert.ok(section.clauses.length > 0, `section ${section.number} has content`);
  });
});

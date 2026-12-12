import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  doctorLinkOptions,
  LINK_OUT_OF_RANGE_FORM_MESSAGE,
  outOfRangeSelections,
  pruneSelections,
  toggleDoctorLink,
  type LinkSelection,
} from "../src/features/directory/tiered-links";
import { doctor, MICRO_AREA_A } from "./support/directory-fixtures";

const at = (meters: number) => ({ latitude: 12.97 + meters / 111_195, longitude: 77.59 });

/** The "Gghh" device-test case: a chemist locked in Gandhi Bazaar must never keep a Jayanagar doctor ~2.5 km away. */
describe("Add Chemist: a link beyond 200 m can never survive a pin change or be submitted", () => {
  const anitaRao = doctor({ name: "Dr. Anita Rao", ...at(0) });
  const nearby = doctor({ name: "Dr. Nearby", ...at(80) });
  const pool = [anitaRao, nearby];
  const optionsFor = (pin: { latitude: number; longitude: number } | null, selected: readonly LinkSelection[]) =>
    doctorLinkOptions(pool, { microAreaId: MICRO_AREA_A, pin, query: "", selected });

  it("re-locking the pin 2.5 km away clears the doctor picked from the first pin and keeps in-range ones", () => {
    const picked: LinkSelection[] = [
      { partnerId: anitaRao.id, tier: "SECONDARY" },
      { partnerId: nearby.id, tier: "PRIMARY" },
    ];
    // Picked while the pin was beside the doctors.
    assert.deepEqual(outOfRangeSelections(picked, optionsFor(at(10), picked)), []);

    const gandhiBazaar = at(2500);
    const options = optionsFor(gandhiBazaar, picked);
    assert.ok(options.every((option) => !option.selectable), "both doctors are > 200 m from the new pin");
    assert.deepEqual(outOfRangeSelections(picked, options).map((s) => s.partnerId).sort(), [anitaRao.id, nearby.id].sort());
    assert.deepEqual(pruneSelections(picked, options), []);

    const halfway = at(240); // Anita 240 m away (blocked), Nearby 160 m (kept)
    assert.deepEqual(pruneSelections(picked, optionsFor(halfway, picked)), [{ partnerId: nearby.id, tier: "PRIMARY" }]);
  });

  it("an out-of-range doctor cannot be picked at all, and submit is blocked while one is selected", () => {
    const [anitaOption] = optionsFor(at(2500), []);
    assert.equal(anitaOption!.selectable, false);
    assert.deepEqual(toggleDoctorLink([], anitaOption!), []);

    const stale: LinkSelection[] = [{ partnerId: anitaRao.id, tier: "SECONDARY" }];
    assert.equal(outOfRangeSelections(stale, optionsFor(at(2500), stale)).length, 1);
    assert.match(LINK_OUT_OF_RANGE_FORM_MESSAGE, /200m/);
  });

  it("a selection with no pin to measure from, or a doctor no longer offered, is also blocked", () => {
    const picked: LinkSelection[] = [{ partnerId: anitaRao.id, tier: "SECONDARY" }];
    assert.equal(outOfRangeSelections(picked, optionsFor(null, picked)).length, 1);
    assert.equal(outOfRangeSelections([{ partnerId: "99999999-9999-4999-8999-999999999999", tier: "PRIMARY" }], optionsFor(at(0), [])).length, 1);
  });
});

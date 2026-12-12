import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildDirectoryEntries,
  chipOptionsFor,
  compareByName,
  cycleIndex,
  filterEntries,
  resolveChip,
  sortableName,
  swipeStep,
  switcherLabel,
  SWIPE_THRESHOLD_DP,
  type DirectoryEntry,
} from "../src/features/directory/entries";
import { formatPlace, isDirectoryVisible, isPendingStatus, type TieredLink } from "../src/features/directory/models";
import { chemist, doctor } from "./support/directory-fixtures";

const rao = doctor({ name: "Dr. Anita Rao", specialty: "Cardiologist" });
const iyer = doctor({ name: "Dr. Iyer", specialty: "Pediatrician", facilityType: "MAIN_GATE", facilityName: "Lotus Hospital" });
const khan = doctor({ name: "Dr. Khan", specialty: "Dermatologist", status: "PENDING_APPROVAL", isPending: true });
const gone = doctor({ name: "Dr. Rejected", status: "REJECTED" });

const sai = chemist({ name: "Sri Sai Medicals", linkedDoctorId: rao.id, linkedDoctorName: rao.name, customerStatus: "EXISTING" });
const lotusRx = chemist({ name: "Lotus Pharmacy", linkedDoctorId: rao.id, linkedDoctorName: rao.name });
const solo = chemist({ name: "Green Cross", customerStatus: "NEW" });
const orphan = chemist({ name: "Orphan Chemist", linkedDoctorId: gone.id, linkedDoctorName: gone.name, customerStatus: "EXISTING" });
const pendingChemist = chemist({ name: "Fresh Pharmacy", status: "PENDING_APPROVAL", isPending: true });

const entries = buildDirectoryEntries([rao, iyer, khan, gone], [sai, lotusRx, solo, orphan, pendingChemist]);
const names = (list: readonly DirectoryEntry[]) =>
  list.map((entry) => (entry.type === "independent_chemist" ? entry.chemist.name : entry.doctor.name));

describe("Directory pairing (Doctor -> Chemist)", () => {
  it("groups every linked chemist under its doctor as a linked pair", () => {
    const pair = entries.find((entry) => entry.type === "linked_pair");
    assert.ok(pair && pair.type === "linked_pair");
    assert.equal(pair.doctor.id, rao.id);
    assert.deepEqual(pair.chemists.map((c) => c.name), ["Lotus Pharmacy", "Sri Sai Medicals"]);
  });

  it("shows doctors without linked chemists as dispensing doctors", () => {
    const dispensing = entries.filter((entry) => entry.type === "dispensing_doctor");
    assert.deepEqual(names(dispensing), ["Dr. Iyer", "Dr. Khan"]);
  });

  it("shows unlinked chemists, and chemists whose doctor is not visible, as independent", () => {
    const independent = entries.filter((entry) => entry.type === "independent_chemist");
    assert.deepEqual(names(independent), ["Fresh Pharmacy", "Green Cross", "Orphan Chemist"]);
  });

  it("drops rejected and inactive rows", () => {
    assert.ok(!names(entries).includes("Dr. Rejected"));
    assert.equal(isDirectoryVisible("REJECTED"), false);
    assert.equal(isDirectoryVisible("INACTIVE"), false);
    assert.equal(isDirectoryVisible("PIN_REDROP_REQUIRED"), true);
    assert.equal(isPendingStatus("PENDING_APPROVAL"), true);
    assert.equal(isPendingStatus("ACTIVE"), false);
  });

  it("formats `Micro-Area · Area code`", () => {
    assert.equal(formatPlace(rao), "Dev 4th Block · DEV-TST-01");
    assert.equal(formatPlace({ microAreaName: null, areaCode: "DEV-TST-01" }), "DEV-TST-01");
  });
});

describe("Directory entity-type filters", () => {
  const run = (type: Parameters<typeof filterEntries>[1]["type"], chip = "ALL", query = "") => names(filterEntries(entries, { type, chip, query }));

  it("All Entities shows every card shape", () => {
    assert.equal(run("ALL").length, 6);
  });

  it("Linked Pairs only shows doctors with 1+ chemists", () => {
    assert.deepEqual(run("LINKED_PAIRS"), ["Dr. Anita Rao"]);
  });

  it("Dispensing Doctors only shows doctors with zero linked chemists", () => {
    assert.deepEqual(run("DISPENSING_DOCTORS"), ["Dr. Iyer", "Dr. Khan"]);
  });

  it("Independent Chemists only shows unlinked retail chemists", () => {
    assert.deepEqual(run("INDEPENDENT_CHEMISTS"), ["Fresh Pharmacy", "Green Cross", "Orphan Chemist"]);
  });

  it("My Pending shows entries waiting for approval", () => {
    assert.deepEqual(run("MY_PENDING"), ["Fresh Pharmacy", "Dr. Khan"]);
  });

  it("a pending chemist inside a linked pair keeps the pair under My Pending", () => {
    const withPending = buildDirectoryEntries([rao], [chemist({ name: "New Link", linkedDoctorId: rao.id, status: "PENDING_APPROVAL", isPending: true })]);
    assert.deepEqual(names(filterEntries(withPending, { type: "MY_PENDING", chip: "ALL", query: "" })), ["Dr. Anita Rao"]);
  });
});

describe("Directory chips and live search", () => {
  it("doctor views offer the base specialties plus distinct specialties from the data", () => {
    const extra = buildDirectoryEntries([doctor({ specialty: "Neurologist" })], []);
    const labels = chipOptionsFor("ALL", extra).map((chip) => chip.label);
    assert.deepEqual(labels.slice(0, 3), ["All", "General Physician", "Cardiologist"]);
    assert.ok(labels.includes("Neurologist"));
    assert.equal(labels.filter((label) => label === "Cardiologist").length, 1);
  });

  it("Independent Chemists swaps to All / New Chemist / Existing Chemist", () => {
    assert.deepEqual(chipOptionsFor("INDEPENDENT_CHEMISTS", entries).map((chip) => chip.label), ["All", "New Chemist", "Existing Chemist"]);
  });

  it("filters by specialty chip and by New / Existing chip", () => {
    assert.deepEqual(names(filterEntries(entries, { type: "ALL", chip: "Pediatrician", query: "" })), ["Dr. Iyer"]);
    assert.deepEqual(names(filterEntries(entries, { type: "INDEPENDENT_CHEMISTS", chip: "EXISTING", query: "" })), ["Orphan Chemist"]);
    assert.deepEqual(names(filterEntries(entries, { type: "INDEPENDENT_CHEMISTS", chip: "NEW", query: "" })), ["Fresh Pharmacy", "Green Cross"]);
  });

  it("falls back to All when the active chip no longer exists", () => {
    assert.equal(resolveChip("INDEPENDENT_CHEMISTS", "Cardiologist", entries), "ALL");
    assert.equal(resolveChip("ALL", "Cardiologist", entries), "Cardiologist");
  });

  it("searches doctor, chemist, specialty, facility and micro-area / area code", () => {
    const q = (query: string) => names(filterEntries(entries, { type: "ALL", chip: "ALL", query }));
    assert.deepEqual(q("rao"), ["Dr. Anita Rao", "Dr. Khan"], "Dr. Khan shares the default 'Rao Heart Clinic' facility");
    assert.deepEqual(q("sri sai"), ["Dr. Anita Rao"], "a linked chemist match surfaces its pair");
    assert.deepEqual(q("pediatric"), ["Dr. Iyer"]);
    assert.deepEqual(q("lotus hospital"), ["Dr. Iyer"]);
    assert.equal(q("dev-tst-01").length, 6);
    assert.equal(q("4th block").length, 6);
    assert.deepEqual(q("zzzz"), []);
  });

  it("requires every typed word to match and ignores case and spacing", () => {
    const q = (query: string) => names(filterEntries(entries, { type: "ALL", chip: "ALL", query }));
    assert.deepEqual(q("  GREEN   cross "), ["Green Cross"]);
    assert.deepEqual(q("green rao"), []);
  });
});

describe("Directory A -> Z ordering", () => {
  it("ignores a leading `Dr.` / `Dr` / `DR.` honorific and case", () => {
    assert.equal(sortableName("Dr. Anita Rao"), "Anita Rao");
    assert.equal(sortableName("  DR  vikram   Shetty"), "vikram Shetty");
    assert.equal(sortableName("Drishti Pharma"), "Drishti Pharma", "a name that merely starts with Dr is untouched");
    assert.ok(compareByName({ name: "Dr. Anita Rao", id: "2" }, { name: "Dr. Vikram Shetty", id: "1" }) < 0);
    assert.ok(compareByName({ name: "dr. anita rao", id: "1" }, { name: "Dr. Bhavna", id: "2" }) < 0);
  });

  it("All Entities is one deterministic A -> Z list across all three card shapes", () => {
    assert.deepEqual(names(entries), ["Dr. Anita Rao", "Fresh Pharmacy", "Green Cross", "Dr. Iyer", "Dr. Khan", "Orphan Chemist"]);
    const shuffled = buildDirectoryEntries([khan, gone, iyer, rao], [pendingChemist, orphan, solo, lotusRx, sai]);
    assert.deepEqual(names(shuffled), names(entries), "input order never changes the result");
  });

  it("sorts linked pairs and dispensing doctors by doctor name, independent chemists by shop name", () => {
    const list = buildDirectoryEntries(
      [doctor({ name: "Dr. Vikram Shetty" }), doctor({ name: "Dr. anita Rao" }), doctor({ name: "Dr. Bhavna Iyer" })],
      [chemist({ name: "Zen Medicals" }), chemist({ name: "apollo pharmacy" })],
    );
    assert.deepEqual(names(list), ["Dr. anita Rao", "apollo pharmacy", "Dr. Bhavna Iyer", "Dr. Vikram Shetty", "Zen Medicals"]);
  });
});

describe("Linked pair: Primary chemist first + `+1` switcher", () => {
  const tiered = (partnerId: string, partnerName: string, tier: TieredLink["tier"], status: TieredLink["status"] = "ACTIVE"): TieredLink => ({
    linkId: `link-${partnerId}`,
    partnerId,
    partnerName,
    partnerCode: null,
    tier,
    distanceMeters: 40,
    status,
  });
  const primaryRx = chemist({ name: "Zeta Pharmacy" });
  const secondaryRx = chemist({ name: "Alpha Medicals" });
  const territoryRx = chemist({ name: "Beta Chemists" });
  const pendingPrimary = chemist({ name: "Aaron Pharma", status: "PENDING_APPROVAL", isPending: true });
  const dr = doctor({
    name: "Dr. Mehta",
    linkedChemists: [
      tiered(territoryRx.id, territoryRx.name, "TERRITORY"),
      tiered(secondaryRx.id, secondaryRx.name, "SECONDARY"),
      tiered(pendingPrimary.id, pendingPrimary.name, "PRIMARY", "PENDING_APPROVAL"),
      tiered(primaryRx.id, primaryRx.name, "PRIMARY"),
    ],
  });

  it("orders PRIMARY -> SECONDARY -> TERRITORY; a pending chemist never pushes the active Primary behind it", () => {
    const [pair] = buildDirectoryEntries([dr], [secondaryRx, pendingPrimary, territoryRx, primaryRx]);
    assert.ok(pair?.type === "linked_pair");
    assert.deepEqual(
      pair.chemists.map((c) => [c.name, c.linkTier, c.linkPending]),
      [
        ["Zeta Pharmacy", "PRIMARY", false],
        ["Aaron Pharma", "PRIMARY", true],
        ["Alpha Medicals", "SECONDARY", false],
        ["Beta Chemists", "TERRITORY", false],
      ],
    );
  });

  it("the `+N` pill cycles Primary -> Secondary -> Territory -> Primary and labels the position", () => {
    const count = 3;
    const seen = [0];
    for (let step = 0; step < count; step++) seen.push(cycleIndex(seen[seen.length - 1]!, count, 1));
    assert.deepEqual(seen, [0, 1, 2, 0]);
    assert.equal(cycleIndex(0, count, -1), 2, "swiping back from the Primary wraps to the last chemist");
    assert.equal(cycleIndex(7, count, 1), 1, "a stale index (fewer chemists after a refresh) restarts from the Primary");
    assert.equal(cycleIndex(0, 1, 1), 0);
    assert.equal(switcherLabel(0, 3), "+2");
    assert.equal(switcherLabel(0, 2), "+1");
    assert.equal(switcherLabel(1, 3), "2/3");
    assert.equal(switcherLabel(0, 1), null, "no switcher for a single chemist");
  });

  it("only a clearly horizontal swipe past the threshold flips the chemist", () => {
    assert.equal(swipeStep(-(SWIPE_THRESHOLD_DP + 1), 4), 1, "swipe left -> next");
    assert.equal(swipeStep(SWIPE_THRESHOLD_DP + 1, -4), -1, "swipe right -> previous");
    assert.equal(swipeStep(-(SWIPE_THRESHOLD_DP - 1), 0), 0, "too short");
    assert.equal(swipeStep(-60, 80), 0, "mostly vertical is a scroll");
    assert.equal(swipeStep(Number.NaN, 0), 0);
  });
});

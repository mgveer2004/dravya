import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ApiError, NetworkError } from "../src/api/errors";
import {
  chemistDetails,
  chemistHero,
  contactActions,
  doctorDetails,
  doctorHero,
  extraChipLabel,
  linkDistanceLabel,
  linkedChemistsEmptyState,
  linkedRowSubtitle,
  linkSubtitle,
  mailtoHref,
  orderLinked,
  formatLastVisited,
  splitLinked,
  statusPill,
  telHref,
  visitStats,
  whatsappDigits,
} from "../src/features/directory/profile-view";
import {
  buildLinkRequest,
  canRequestLinkFromChemist,
  canRequestLinkFromDoctor,
  defaultLinkTier,
  describeLinkError,
  eligibleChemistsForDoctor,
  eligibleDoctorsForChemist,
} from "../src/features/directory/link-requests";
import { profileHref } from "../src/features/directory/profile-route";
import { chemist, doctor } from "./support/directory-fixtures";

const UUID_A = "11111111-1111-4111-8111-111111111111";
const UUID_B = "22222222-2222-4222-8222-222222222222";

describe("profile route", () => {
  it("opens full-page Stack screens, not sheets", () => {
    assert.deepEqual(profileHref({ type: "doctor", id: "x" }), { pathname: "/(mr)/doctor/[id]", params: { id: "x" } });
    assert.deepEqual(profileHref({ type: "chemist", id: "y" }), { pathname: "/(mr)/chemist/[id]", params: { id: "y" } });
  });
});

describe("visit stats strip", () => {
  const NOW = new Date("2026-12-12T06:00:00.000Z"); // 11:30 IST, 12 Dec

  it("shows this month, career total and Last Visited (no visit stage)", () => {
    const tiles = visitStats({ visitsThisMonth: 3, totalCareerVisits: 14, lastVisitedAt: "2026-12-10T05:00:00.000Z" }, NOW);
    assert.deepEqual(
      tiles.map((t) => [t.label, t.value]),
      [
        ["This Month", "3"],
        ["Career Total", "14"],
        ["Last Visited", "2d ago"],
      ],
    );
    assert.equal(tiles.some((tile) => tile.label === "Visit Stage" || tile.value.includes("/ 9")), false);
  });

  it("never shows negative counts", () => {
    assert.equal(visitStats({ visitsThisMonth: -2, totalCareerVisits: 0, lastVisitedAt: null }, NOW)[0]!.value, "0");
  });

  it("formats Last Visited by IST calendar day", () => {
    assert.equal(formatLastVisited(null, NOW), "Never");
    assert.equal(formatLastVisited("garbage", NOW), "Never");
    assert.equal(formatLastVisited("2026-12-11T19:00:00.000Z", NOW), "Today", "00:30 IST on the 12th is today");
    assert.equal(formatLastVisited("2026-12-11T18:00:00.000Z", NOW), "Yesterday", "23:30 IST on the 11th is yesterday");
    assert.equal(formatLastVisited("2026-12-13T00:00:00.000Z", NOW), "Today", "clock skew into the future reads Today");
    assert.equal(formatLastVisited("2026-12-06T06:00:00.000Z", NOW), "6d ago");
    assert.equal(formatLastVisited("2026-12-05T06:00:00.000Z", NOW), "05 Dec", "7+ days shows the date");
    assert.equal(formatLastVisited("2026-12-08T02:00:00.000Z", new Date("2026-12-20T06:00:00.000Z")), "08 Dec");
    assert.equal(formatLastVisited("2026-01-01T00:00:00.000Z", NOW), "01 Jan");
  });
});

describe("profile hero (each fact once)", () => {
  it("doctor: qualification · specialty, facility, Area · Micro-Area, code, pin-mode and dispensing pills", () => {
    const hero = doctorHero(doctor({ qualification: "MD", specialty: "General Physician", code: "DHC26HCPA0001" }), true);
    assert.equal(hero.subtitle, "MD · General Physician");
    assert.equal(hero.facility, "Rao Heart Clinic");
    assert.equal(hero.place, "Devanahalli Test · Dev 4th Block");
    assert.equal(hero.code, "DHC26HCPA0001");
    assert.deepEqual(hero.pills.map((pill) => pill.label), ["Front Door", "Dispensing"]);
    assert.deepEqual(doctorHero(doctor({ facilityType: "MAIN_GATE" }), false).pills.map((pill) => pill.label), ["Main Gate"]);
  });

  it("drops an `Other` qualification and a missing specialty instead of showing placeholders", () => {
    assert.equal(doctorHero(doctor({ qualification: "OTHER", specialty: null }), false).subtitle, null);
    assert.equal(doctorHero(doctor({ code: null }), false).code, "Code assigned on approval");
  });

  it("chemist: `Owner: …` line, customer status and Independent pills", () => {
    const hero = chemistHero(chemist({ ownerName: " K.  Lakshmi ", customerStatus: "EXISTING" }), true);
    assert.equal(hero.subtitle, "Owner: K. Lakshmi");
    assert.deepEqual(hero.pills.map((pill) => pill.label), ["Existing Customer", "Independent"]);
    assert.deepEqual(chemistHero(chemist({ customerStatus: "NEW" }), false).pills.map((pill) => pill.label), ["New Prospect"]);
  });

  it("the details grid never repeats a hero fact", () => {
    const dr = doctor({ category: "B", opdWindow: "EVENING", gender: "FEMALE", medicalRegNumber: " KMC 1234 ", address: "12 Main Rd", isDispensing: true });
    const details = doctorDetails(dr);
    assert.deepEqual(
      details.cells.map((cell) => [cell.label, cell.value]),
      [
        ["Clinic Tier", "Class B · Medium"],
        ["OPD Window", "Evening OPD"],
        ["Gender", "Female"],
        ["Medical Reg. No.", "KMC 1234"],
        ["GPS Pin", "8m accuracy"],
      ],
    );
    assert.equal(details.address, "12 Main Rd");
    const hero = doctorHero(dr, true);
    const heroText = [hero.name, hero.subtitle, hero.facility, hero.place, hero.code, ...hero.pills.map((pill) => pill.label)].join(" | ");
    for (const cell of details.cells) assert.equal(heroText.includes(cell.value ?? "\u0000"), false, `${cell.label} is not already in the hero`);
    for (const repeated of ["Code", "Facility type", "Customer", "Pin Mode", "Dispensing", "Specialty"]) {
      assert.equal(details.cells.some((cell) => cell.label === repeated), false, `${repeated} is not repeated in the grid`);
    }
  });

  it("always shows all five doctor cells; empty ones read null (`Not added`) with `+ Add` when editable", () => {
    const sparse = doctorDetails(doctor({ category: null, opdWindow: null, gender: null, medicalRegNumber: null, pinAccuracyMeters: 0, address: null }), true);
    assert.deepEqual(
      sparse.cells.map((cell) => [cell.label, cell.value, cell.action?.mode ?? null]),
      [
        ["Clinic Tier", null, "add"],
        ["OPD Window", null, "add"],
        ["Gender", null, "add"],
        ["Medical Reg. No.", null, "add"],
        ["GPS Pin", null, null],
      ],
    );
    assert.equal(sparse.address, null);
    assert.equal(
      doctorDetails(doctor({ category: null }), false).cells.every((cell) => cell.action === null),
      true,
      "read-only rows offer no action",
    );
  });

  it("filled fill-once cells lock; a filled OPD window stays editable; the pin is never editable", () => {
    const details = doctorDetails(doctor({ category: "A", opdWindow: "MORNING", gender: "MALE", medicalRegNumber: "KMC 1" }), true);
    assert.deepEqual(
      details.cells.map((cell) => [cell.key, cell.action?.mode ?? null]),
      [
        ["category", null],
        ["opd_window", "edit"],
        ["gender", null],
        ["medical_reg_number", null],
        ["pin", null],
      ],
    );
    assert.equal(doctorDetails(doctor({ sharedFacilityId: UUID_A }), true).cells.at(-1)!.value, "Shared gate");
  });

  it("chemist details: drug license + pin accuracy always; owner and customer status stay in the hero", () => {
    const details = chemistDetails(chemist({ ownerName: "R. Kumar", customerStatus: "EXISTING", drugLicenseNumber: "KA-B21-1", address: "5 Cross" }), true);
    assert.deepEqual(details.cells.map((cell) => cell.label), ["Drug License No.", "GPS Pin"]);
    assert.equal(details.cells[0]!.action, null, "a set drug license is locked for the MR");
    assert.equal(details.address, "5 Cross");
    const empty = chemistDetails(chemist({ drugLicenseNumber: null }), true);
    assert.deepEqual(empty.cells[0], { key: "drug_license_number", label: "Drug License No.", value: null, action: { field: "drug_license_number", mode: "add" } });
  });

  it("maps the status pill, including outbox rows", () => {
    assert.deepEqual(statusPill("ACTIVE"), { label: "Active", active: true });
    assert.deepEqual(statusPill("PENDING_APPROVAL"), { label: "Pending Approval", active: false });
    assert.deepEqual(statusPill("PENDING_APPROVAL", { state: "PENDING_SYNC", reason: null }), { label: "Pending Sync", active: false });
    assert.deepEqual(statusPill("PENDING_APPROVAL", { state: "SYNC_FAILED", reason: "x" }), { label: "Sync Failed", active: false });
  });
});

describe("1-tap contact strip", () => {
  it("builds Call / WhatsApp / Email only for values that exist", () => {
    const actions = contactActions({ phone: "+91 98450 12345", whatsappNumber: "98450 12345", email: " dr.rao@example.com " });
    assert.deepEqual(
      actions.map((action) => [action.kind, action.url]),
      [
        ["call", "tel:+919845012345"],
        ["whatsapp", "https://wa.me/919845012345"],
        ["email", "mailto:dr.rao@example.com"],
      ],
    );
    assert.deepEqual(contactActions({ phone: null, whatsappNumber: "  ", email: null }), []);
  });

  it("never builds a link from a malformed value", () => {
    assert.equal(telHref("12"), null);
    assert.equal(telHref("javascript:alert(1)"), null);
    assert.equal(whatsappDigits("12345"), null);
    assert.equal(whatsappDigits("098450 12345"), "919845012345");
    assert.equal(mailtoHref("not-an-email"), null);
    assert.equal(mailtoHref("a@b.co?bcc=x@y.z"), null, "query strings are refused");
    assert.equal(mailtoHref("a@b.co?subject=hi"), null);
    assert.equal(mailtoHref("Dr.Rao+clinic@mail.example.in"), "mailto:Dr.Rao+clinic@mail.example.in");
    assert.deepEqual(contactActions({ phone: "abc", whatsappNumber: null, email: "x y@z.com" }), []);
  });
});

describe("linked entities", () => {
  const link = (partnerName: string, tier: "PRIMARY" | "SECONDARY" | "TERRITORY", distanceMeters: number, status: "ACTIVE" | "PENDING_APPROVAL" = "ACTIVE") => ({
    link: { linkId: partnerName, partnerId: partnerName, partnerName, partnerCode: null, tier, distanceMeters, status },
    partner: null,
  });

  it("orders Primary -> Secondary -> Territory, active before pending, then nearest", () => {
    const ordered = orderLinked([link("T", "TERRITORY", 10), link("S2", "SECONDARY", 90), link("Pp", "PRIMARY", 5, "PENDING_APPROVAL"), link("S1", "SECONDARY", 40), link("P", "PRIMARY", 120)]);
    assert.deepEqual(
      ordered.map((item) => item.link.partnerName),
      ["P", "Pp", "S1", "S2", "T"],
    );
  });

  it("shows the first as primary and the rest behind a +N toggle", () => {
    assert.deepEqual(splitLinked([1, 2, 3]), { primary: 1, extras: [2, 3] });
    assert.deepEqual(splitLinked([]), { primary: null, extras: [] });
    assert.equal(extraChipLabel(2), "+2");
  });

  it("labels each partner row with its tier, distance and approval state", () => {
    assert.equal(linkSubtitle({ tier: "PRIMARY", distanceMeters: 35.4, status: "ACTIVE" }, "Dev 4th Block"), "Primary · 35m · Dev 4th Block");
    assert.equal(linkSubtitle({ tier: "TERRITORY", distanceMeters: 180, status: "PENDING_APPROVAL" }, null), "Territory · 180m · Awaiting ASM approval");
    assert.equal(linkSubtitle({ tier: "SECONDARY", distanceMeters: 0, status: "ACTIVE" }, ""), "Secondary");
    assert.equal(linkDistanceLabel(35.4), "35m");
    assert.equal(linkDistanceLabel(0), null);
    assert.equal(linkedRowSubtitle({ status: "PENDING_APPROVAL" }, ["Cardiologist", null, " Dev 4th Block "]), "Cardiologist · Dev 4th Block · Awaiting ASM approval");
    assert.equal(linkedRowSubtitle({ status: "ACTIVE" }, [null]), null);
  });
});

describe("Doctor profile: Linked Chemists empty-state copy", () => {
  it("a dispensing doctor dispenses directly; an ACTIVE one also gets + Link", () => {
    const active = doctor({ isDispensing: true });
    assert.deepEqual(linkedChemistsEmptyState(active), { message: "Dispensing doctor — dispenses medicines directly.", hint: null });
    assert.equal(canRequestLinkFromDoctor(active), true);
  });

  it("a non-dispensing doctor with no chemists is never called dispensing", () => {
    const active = doctor({ isDispensing: false });
    const view = linkedChemistsEmptyState(active);
    assert.deepEqual(view, { message: "No chemist linked yet.", hint: null });
    assert.doesNotMatch(JSON.stringify(view), /dispens|treated as/i);
    assert.equal(canRequestLinkFromDoctor(active), true);
  });

  it("before approval there is no + Link, only when linking opens", () => {
    for (const isDispensing of [true, false]) {
      const pendingDoctor = doctor({ isDispensing, status: "PENDING_APPROVAL" });
      assert.equal(linkedChemistsEmptyState(pendingDoctor).hint, "You can link a chemist once your ASM approves this doctor.");
      assert.equal(canRequestLinkFromDoctor(pendingDoctor), false);
    }
    assert.equal(linkedChemistsEmptyState(doctor({ isDispensing: false, status: "PENDING_APPROVAL" })).message, "No chemist linked yet.");
    assert.equal(linkedChemistsEmptyState(doctor({ isDispensing: true, status: "PENDING_APPROVAL" })).message, "Dispensing doctor — dispenses medicines directly.");
  });
});

describe("+ Link eligibility (mirrors POST /api/link-requests, <= 200 m for every tier)", () => {
  const at = (meters: number) => ({ latitude: 12.97 + meters / 111_195, longitude: 77.59 });
  const dr = doctor({ name: "Dr. Rao" });
  const free = chemist({ name: "Free Rx", ...at(40) });
  const servesAnother = chemist({ name: "Shared Rx", linkedDoctorId: UUID_A, ...at(80) });
  const pending = chemist({ name: "Pending Rx", pendingLinks: [{ id: UUID_B, partnerId: dr.id, partnerName: dr.name }] });
  const alreadyLinked = chemist({
    name: "Mine Rx",
    linkedDoctors: [{ linkId: UUID_B, partnerId: dr.id, partnerName: dr.name, partnerCode: null, tier: "SECONDARY", distanceMeters: 10, status: "ACTIVE" }],
  });
  const unapproved = chemist({ name: "New Rx", status: "PENDING_APPROVAL", isPending: true });
  const otherArea = chemist({ name: "Other Area Rx", areaId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb" });
  const tooFar = chemist({ name: "Distant Rx", ...at(320) });
  const all = [tooFar, free, servesAnother, pending, alreadyLinked, unapproved, otherArea];

  it("offers approved same-Area chemists not yet paired with this doctor (a chemist may serve many doctors)", () => {
    const candidates = eligibleChemistsForDoctor(dr, all, "");
    assert.deepEqual(
      candidates.map((c) => [c.label, c.distanceMeters, c.selectable, c.blockedReason]),
      [
        ["Free Rx", 40, true, null],
        ["Shared Rx", 80, true, null],
        ["Distant Rx", 320, false, "> 200m (Out of range)"],
      ],
    );
    assert.ok(candidates.every((c) => c.primaryAllowed));
  });

  it("filters the picker by search text", () => {
    assert.deepEqual(eligibleChemistsForDoctor(dr, all, "free").map((c) => c.label), ["Free Rx"]);
    assert.deepEqual(eligibleChemistsForDoctor(dr, all, "nothing"), []);
  });

  it("disallows Primary for a doctor that already has an ACTIVE Primary chemist", () => {
    const taken = doctor({
      name: "Dr. Taken",
      linkedChemists: [{ linkId: UUID_A, partnerId: UUID_B, partnerName: "X", partnerCode: null, tier: "PRIMARY", distanceMeters: 30, status: "ACTIVE" }],
    });
    const [candidate] = eligibleChemistsForDoctor(taken, [free], "");
    assert.equal(candidate?.primaryAllowed, false);
    assert.equal(defaultLinkTier(candidate!), "SECONDARY");
    assert.equal(defaultLinkTier({ primaryAllowed: true }), "PRIMARY");
  });

  it("offers a chemist approved doctors of the same Area (dispensing ones too), hiding ones already linked or pending", () => {
    const other = doctor({ name: "Dr. Iyer", areaId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb" });
    const waiting = doctor({ name: "Dr. Waiting", status: "PENDING_APPROVAL", isPending: true });
    const dispensing = doctor({ name: "Dr. Dispenses", isDispensing: true });
    assert.deepEqual(eligibleDoctorsForChemist(free, [dr, other, waiting, dispensing], "").map((d) => d.label).sort(), ["Dr. Dispenses", "Dr. Rao"]);
    assert.deepEqual(eligibleDoctorsForChemist(alreadyLinked, [dr], ""), []);
    assert.deepEqual(eligibleDoctorsForChemist(pending, [dr], ""), []);
    assert.deepEqual(eligibleDoctorsForChemist(servesAnother, [dr], "").map((d) => d.label), ["Dr. Rao"]);
  });

  it("only approved entities can request a link; an ACTIVE dispensing doctor can, a pending one cannot", () => {
    assert.equal(canRequestLinkFromDoctor(dr), true);
    assert.equal(canRequestLinkFromDoctor(doctor({ status: "PENDING_APPROVAL" })), false);
    assert.equal(canRequestLinkFromDoctor(doctor({ isDispensing: true })), true);
    assert.equal(canRequestLinkFromDoctor(doctor({ isDispensing: true, status: "PENDING_APPROVAL" })), false);
    assert.equal(canRequestLinkFromDoctor(doctor({ isDispensing: true, localSync: { state: "PENDING_SYNC", reason: null } })), false);
    const dispensingDoctor = doctor({ isDispensing: true });
    assert.deepEqual(eligibleChemistsForDoctor(dispensingDoctor, [free, tooFar], "").map((c) => [c.label, c.selectable, c.primaryAllowed]), [
      ["Free Rx", true, true],
      ["Distant Rx", false, true],
    ]);
    assert.equal(canRequestLinkFromChemist(free), true);
    assert.equal(canRequestLinkFromChemist(servesAnother), true);
    assert.equal(canRequestLinkFromChemist(unapproved), false);
    assert.deepEqual(eligibleChemistsForDoctor(doctor({ status: "PENDING_APPROVAL" }), all, ""), []);
  });

  it("builds a strict request body with the two ids and the tier", () => {
    assert.deepEqual(buildLinkRequest(UUID_A, UUID_B, "TERRITORY"), { doctor_id: UUID_A, chemist_id: UUID_B, link_tier: "TERRITORY" });
    assert.equal(buildLinkRequest(UUID_A, UUID_B).link_tier, "SECONDARY");
    assert.throws(() => buildLinkRequest("not-a-uuid", UUID_B));
  });

  it("explains failures in plain language", () => {
    assert.match(describeLinkError(new ApiError(400, "LINK_OUT_OF_RANGE")), /200m/);
    assert.match(describeLinkError(new ApiError(409, "PRIMARY_CHEMIST_ALREADY_SET")), /Primary/);
    assert.match(describeLinkError(new ApiError(409, "LINK_REQUEST_ALREADY_PENDING")), /already have a link request/);
    assert.match(describeLinkError(new ApiError(409, "AREA_MISMATCH")), /same Area/);
    assert.match(describeLinkError(new NetworkError(false)), /No connection/);
    assert.match(describeLinkError(new ApiError(500, "INTERNAL")), /could not send/);
    assert.match(describeLinkError(new Error("boom")), /could not send/);
  });
});

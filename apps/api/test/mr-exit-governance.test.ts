import "./support/quiet.ts";
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { TeamSummaryResponseSchema } from "@dravya/shared";
import { createFieldHarness, iso, visitItem, type Harness, type Json } from "./support/field-harness.ts";

/**
 * MR exit governance over real Express HTTP + PGlite with forced RLS. Hierarchy (field harness):
 * CEO > SM > RBM1 > ASM1 > MR1 (BLR A1), MR2 (BLR A2), MR4; RBM1 > ASM2 > MR3 (MYS A1); RBM2 has no team.
 */
describe("PATCH /api/users/:id/status: MR exit governance (HTTP + PGlite)", () => {
  let h: Harness;
  const setStatus = (who: string, mr: string, status: string) => h.call(who, "PATCH", `/api/users/${h.uid(mr)}/status`, { status });
  const statusOf = async (who: string) =>
    (await h.owner<{ status: string }>("SELECT status::text AS status FROM public.users WHERE id = $1", [h.uid(who)]))[0]!.status;
  const activeAssignments = (who: string) =>
    h.owner<{ area_id: string }>("SELECT area_id FROM public.area_assignments WHERE mr_user_id = $1 AND unassigned_at IS NULL", [h.uid(who)]);
  const visitCount = async (who: string) =>
    (await h.owner<{ n: number }>("SELECT count(*)::int AS n FROM public.visits WHERE mr_user_id = $1", [h.uid(who)]))[0]!.n;
  const today = () => `from=${h.today}&to=${h.today}`;
  const teamSummary = async (who: string) =>
    TeamSummaryResponseSchema.parse(h.ok(await h.call(who, "GET", `/api/reports/team-summary?${today()}`)));
  const rosterOf = async (who: string) => (await teamSummary(who)).mrs.map((row) => row.mr.full_name);
  const areaOf = (body: Json, areaId: string) =>
    (body.zones as Json[]).flatMap((zone) => zone.areas as Json[]).find((area) => area.id === areaId)!;

  before(async () => {
    h = await createFieldHarness();
    // History that must survive the exit: MR1 starts today's route, logs a did-not-meet visit and a ₹900 POB audit.
    h.ok(await h.call("MR1", "POST", `/api/routes/${h.route.MR1_TODAY}/start`, {}));
    const missed = visitItem(await h.targetOf("MR1_TODAY", "Gwm45"), { status: "DID_NOT_MEET", met: false, did_not_meet_reason: "In surgery" }, { occurred_at: iso(-300) });
    const audit = visitItem(
      await h.targetOf("MR1_TODAY", "Chon"),
      {
        chemistAuditExecution: {
          linkedDoctorRcpa: [],
          topCompetitorBrand: "Dolo 650",
          competitorIssue: "NONE",
          shelfStocks: [{ productId: h.ids.P1, status: "IN_STOCK", shelfUnits: 10 }],
          dravyaCounterIssue: "NONE",
          pobAmountInr: 900,
          formOpenedAt: iso(-300),
          formSubmittedAt: iso(-200),
        },
      },
      { occurred_at: iso(-200) },
    );
    for (const item of [missed, audit]) {
      assert.deepEqual((await h.sync("MR1", [item]))[0], { client_uuid: item.client_uuid, status: "ACCEPTED" });
    }
  });
  after(async () => {
    await h?.close();
  });

  it("an ASM cannot exit their own MR (403 EXIT_REQUIRES_HIGHER_ROLE); the MR stays ACTIVE and keeps the Area", async () => {
    const error = h.fails(await setStatus("ASM1", "MR1", "EXITED"), 403, "EXIT_REQUIRES_HIGHER_ROLE");
    assert.equal(error.details?.message, "Only RBM or above can mark an MR as exited. You can suspend the MR instead.");
    assert.equal(await statusOf("MR1"), "ACTIVE");
    assert.deepEqual(await activeAssignments("MR1"), [{ area_id: h.ids.BLR_A1 }]);
  });

  it("an ASM can still suspend and then reactivate their own MR", async () => {
    assert.equal(h.ok(await setStatus("ASM1", "MR2", "SUSPENDED")).user.status, "SUSPENDED");
    assert.deepEqual(await activeAssignments("MR2"), [{ area_id: h.ids.BLR_A2 }], "a suspension never frees the Area");
    assert.equal(h.ok(await setStatus("ASM1", "MR2", "ACTIVE")).user.status, "ACTIVE");
  });

  it("subtree scope: an RBM outside the chain cannot exit, and suspension stays the direct manager's call", async () => {
    h.fails(await setStatus("RBM2", "MR1", "EXITED"), 403, "NOT_DIRECT_MANAGER");
    h.fails(await setStatus("RBM1", "MR1", "SUSPENDED"), 403, "NOT_DIRECT_MANAGER");
    h.fails(await h.call("RBM1", "PATCH", "/api/users/00000000-0000-4000-8000-000000000000/status", { status: "EXITED" }), 403, "NOT_DIRECT_MANAGER");
    assert.equal(await statusOf("MR1"), "ACTIVE");
    assert.equal((await activeAssignments("MR1")).length, 1);
  });

  it("the RBM exits an indirect-report MR: Areas free up atomically, the roster drops the MR, and history stays", async () => {
    const visitsBefore = await visitCount("MR1");
    assert.ok(visitsBefore > 0);
    h.ok(await setStatus("ASM1", "MR4", "SUSPENDED"));
    const before = await teamSummary("CEO");
    const mr1Before = before.mrs.find((row) => row.mr.id === h.uid("MR1"))!;
    assert.deepEqual(
      [mr1Before.kpi.did_not_meet, mr1Before.chemists_met, mr1Before.pob_total_inr, mr1Before.pob_orders_count],
      [1, 1, 900, 1],
      "MR1's work is on the roster before the exit",
    );
    const asm1Before = before.asms.find((row) => row.asm.id === h.uid("ASM1"))!;

    assert.equal(h.ok(await setStatus("RBM1", "MR1", "EXITED")).user.status, "EXITED");

    const afterExit = await teamSummary("CEO");
    assert.ok(!afterExit.mrs.some((row) => row.mr.id === h.uid("MR1")), "MR1 is off the mrs[] roster");
    // Logged work (KPIs, met mix, POB) stays; `chemists` is a snapshot of the Areas MRs hold now, so the freed Area drops out.
    const loggedWork = ({ kpi, doctors_met, chemists_met, pob_total_inr, pob_orders_count }: typeof before.totals) => ({
      kpi,
      doctors_met,
      chemists_met,
      pob_total_inr,
      pob_orders_count,
    });
    assert.deepEqual(loggedWork(afterExit.totals), loggedWork(before.totals), "team totals still count the exited MR's visits and POB");
    assert.deepEqual([afterExit.totals.pob_total_inr, afterExit.totals.kpi.did_not_meet], [900, 1], "MR1 is the only source of both");
    const asm1After = afterExit.asms.find((row) => row.asm.id === h.uid("ASM1"))!;
    assert.deepEqual(loggedWork(asm1After), loggedWork(asm1Before), "ASM1's rollup still counts the exited MR's work");

    const closed = await h.owner<{ unassigned_by: string; unassigned_at: Date | null }>(
      "SELECT unassigned_by, unassigned_at FROM public.area_assignments WHERE mr_user_id = $1",
      [h.uid("MR1")],
    );
    assert.equal(closed.length, 1, "the assignment row is kept as history");
    assert.ok(closed[0]!.unassigned_at);
    assert.equal(closed[0]!.unassigned_by, h.uid("RBM1"));

    const territories = h.ok(await h.call("ASM1", "GET", "/api/my-territories"));
    assert.deepEqual(
      [areaOf(territories, h.ids.BLR_A1!).needs_mr, areaOf(territories, h.ids.BLR_A1!).mr],
      [true, null],
      "BLR A1 is Vacant at once",
    );
    assert.equal(areaOf(territories, h.ids.BLR_A2!).mr.id, h.uid("MR2"), "other MRs' Areas are untouched");

    for (const who of ["ASM1", "RBM1", "CEO"]) {
      const roster = await rosterOf(who);
      assert.ok(!roster.includes("MR1"), `${who}: the exited MR is off the roster`);
      assert.ok(roster.includes("MR2") && roster.includes("MR4"), `${who}: ACTIVE and SUSPENDED MRs stay visible`);
    }

    assert.equal(await visitCount("MR1"), visitsBefore, "no visit is deleted");
    const summary = h.ok(await h.call("ASM1", "GET", `/api/reports/mr-summary?mrId=${h.uid("MR1")}&${today()}`));
    assert.equal(summary.mr.id, h.uid("MR1"));
    assert.equal(summary.totals.did_not_meet, 1);
    assert.ok((summary.eod_detail.doctor_visits as Json[]).some((v) => v.doctor_id === h.ent.Gwm45), "the EOD timeline still reads");
    const profile = h.ok(await h.call("RBM1", "GET", `/api/mrs/${h.uid("MR1")}/profile`));
    assert.deepEqual([profile.mr.status, profile.areas], ["EXITED", []]);

    const history = h.ok(await h.call("ASM1", "GET", `/api/areas/${h.ids.BLR_A1}/mr-history`));
    assert.deepEqual(
      (history.items as Json[]).map((row) => [row.mr.id, row.is_active, row.unassigned_by]),
      [[h.uid("MR1"), false, h.uid("RBM1")]],
    );

    h.fails(await h.call("MR1", "GET", "/api/auth/me"), 401, "USER_EXITED");
    h.fails(await setStatus("ASM1", "MR1", "ACTIVE"), 409, "USER_ALREADY_EXITED");
  });

  it("a Senior Manager can exit an MR three levels down, freeing that MR's Area", async () => {
    assert.equal(h.ok(await setStatus("SM", "MR3", "EXITED")).user.status, "EXITED");
    assert.deepEqual(await activeAssignments("MR3"), []);
    const territories = h.ok(await h.call("ASM2", "GET", "/api/my-territories"));
    assert.deepEqual([areaOf(territories, h.ids.MYS_A1!).needs_mr, areaOf(territories, h.ids.MYS_A1!).mr], [true, null]);
  });
});

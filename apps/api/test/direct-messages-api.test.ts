import "./support/quiet.ts";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import {
  DirectMessageListResponseSchema,
  DirectMessageThreadsResponseSchema,
  MarkThreadReadResponseSchema,
  SendDirectMessageResponseSchema,
} from "@dravya/shared";
import { createFieldHarness, type Harness, type Json, type PgErr } from "./support/field-harness.ts";

/**
 * Option A, Pass 1: text-only MR <-> ASM direct messages (drizzle/0025) over real Express HTTP against PGlite.
 * Hierarchy (field harness): CEO > SM > RBM1 > ASM1 > MR1, MR2, MR4;  RBM1 > ASM2 > MR3;  RBM2 has no team.
 */
describe("direct messages: MR <-> ASM (HTTP + PGlite)", () => {
  let h: Harness;
  let notificationsBefore = 0;
  let pushesBefore = 0;
  const call: Harness["call"] = (...args) => h.call(...args);
  const ok = (res: Parameters<Harness["ok"]>[0], status?: number) => h.ok(res, status);
  const fails = (res: Parameters<Harness["fails"]>[0], status: number, code: string) => h.fails(res, status, code);

  const threads = async (who: string) => DirectMessageThreadsResponseSchema.parse(ok(await call(who, "GET", "/api/messages/threads")));
  const threadWith = async (who: string, peer: string) => (await threads(who)).items.find((t) => t.peer.id === h.uid(peer))!;
  const send = async (from: string, to: string, body: Json, status = 201) =>
    SendDirectMessageResponseSchema.parse(ok(await call(from, "POST", `/api/messages/threads/${h.uid(to)}`, body), status)).message;
  const list = async (who: string, peer: string, qs = "") =>
    DirectMessageListResponseSchema.parse(ok(await call(who, "GET", `/api/messages/threads/${h.uid(peer)}${qs}`)));
  const markRead = async (who: string, peer: string) =>
    MarkThreadReadResponseSchema.parse(ok(await call(who, "POST", `/api/messages/threads/${h.uid(peer)}/read`)));
  const countNotifications = async () => (await h.owner<{ n: number }>("SELECT count(*)::int AS n FROM public.notifications"))[0]!.n;
  /** The statement must be refused by privileges or RLS (SQLSTATE 42501). */
  const denied = (promise: Promise<unknown>, match: RegExp) =>
    assert.rejects(promise, (err: unknown) => {
      assert.equal((err as PgErr).code, "42501", (err as Error).message);
      assert.match((err as Error).message, match);
      return true;
    });

  before(async () => {
    h = await createFieldHarness();
    notificationsBefore = await countNotifications();
    pushesBefore = h.pushes.length;
  });

  after(async () => {
    await h?.close();
  });

  describe("empty thread discovery", () => {
    it("an MR sees exactly their active ASM with no messages yet, and no email / phone", async () => {
      const res = await call("MR1", "GET", "/api/messages/threads");
      const body = DirectMessageThreadsResponseSchema.parse(ok(res));
      assert.deepEqual(body, {
        items: [{ peer: { id: h.uid("ASM1"), full_name: "ASM1", role: "ASM" }, last_message: null, unread_count: 0 }],
        total_unread_count: 0,
      });
      const raw = JSON.stringify(res.body);
      assert.doesNotMatch(raw, /email|phone|@dravya\.test|\+91/, "no contact details in any DM response");
      assert.deepEqual(Object.keys(res.body.items[0].peer).sort(), ["full_name", "id", "role"]);
    });

    it("an ASM sees every active direct MR, never their RBM, another ASM, or another ASM's MRs", async () => {
      const asm1 = await threads("ASM1");
      assert.deepEqual(asm1.items.map((t) => t.peer.full_name), ["MR1", "MR2", "MR4"], "no messages yet: sorted by name");
      assert.ok(asm1.items.every((t) => t.peer.role === "MR" && t.last_message === null && t.unread_count === 0));
      assert.equal(asm1.total_unread_count, 0);
      assert.deepEqual((await threads("ASM2")).items.map((t) => t.peer.full_name), ["MR3"]);
    });

    it("a suspended MR drops out of the ASM's list and cannot be messaged until reactivated", async () => {
      await h.setStatus("MR4", "SUSPENDED");
      try {
        assert.deepEqual((await threads("ASM1")).items.map((t) => t.peer.full_name), ["MR1", "MR2"]);
        fails(await call("ASM1", "POST", `/api/messages/threads/${h.uid("MR4")}`, { body: "hi" }), 404, "DM_PEER_NOT_FOUND");
        fails(await call("ASM1", "GET", `/api/messages/threads/${h.uid("MR4")}`), 404, "DM_PEER_NOT_FOUND");
        fails(await call("MR4", "GET", "/api/messages/threads"), 401, "USER_SUSPENDED");
      } finally {
        await h.setStatus("MR4", "ACTIVE");
      }
      assert.deepEqual((await threads("ASM1")).items.map((t) => t.peer.full_name), ["MR1", "MR2", "MR4"]);
    });
  });

  describe("two-way MR <-> ASM flow and read receipts", () => {
    it("MR -> ASM -> MR round trip with unread counts, read receipts and an idempotent /read", async () => {
      const first = await send("MR1", "ASM1", { body: "Dr. Rao wants samples tomorrow" });
      assert.equal(first.sender_id, h.uid("MR1"));
      assert.equal(first.recipient_id, h.uid("ASM1"));
      assert.equal(first.body, "Dr. Rao wants samples tomorrow");
      assert.equal(first.client_uuid, null);
      assert.equal(first.read_at, null);

      const asmView = await threads("ASM1");
      assert.equal(asmView.total_unread_count, 1);
      assert.equal(asmView.items[0]!.peer.id, h.uid("MR1"), "the thread with a message sorts first");
      assert.equal(asmView.items[0]!.unread_count, 1);
      assert.deepEqual(asmView.items[0]!.last_message, {
        id: first.id, sender_id: h.uid("MR1"), body: first.body, created_at: first.created_at, read_at: null,
      });

      const asmThread = await list("ASM1", "MR1");
      assert.deepEqual(asmThread.peer, { id: h.uid("MR1"), full_name: "MR1", role: "MR" });
      assert.deepEqual(asmThread.items.map((m) => m.id), [first.id]);
      assert.equal(asmThread.next_cursor, null);

      const reply = await send("ASM1", "MR1", { body: "Approved, collect from the depot" });
      const mrView = await threadWith("MR1", "ASM1");
      assert.equal(mrView.unread_count, 1);
      assert.equal(mrView.last_message!.id, reply.id);
      assert.equal((await threads("MR1")).total_unread_count, 1);
      assert.deepEqual((await list("MR1", "ASM1")).items.map((m) => m.id), [reply.id, first.id], "newest first");

      const read = await markRead("MR1", "ASM1");
      assert.equal(read.updated_count, 1);
      assert.ok(Math.abs(Date.parse(read.read_at) - Date.now()) < 60_000);
      const [stamped] = await h.owner<{ read_at: Date | null }>("SELECT read_at FROM public.direct_messages WHERE id = $1", [reply.id]);
      assert.equal(stamped!.read_at?.toISOString(), read.read_at);
      assert.equal((await threadWith("MR1", "ASM1")).unread_count, 0);
      assert.equal((await threads("MR1")).total_unread_count, 0);
      assert.equal((await list("MR1", "ASM1")).items[0]!.read_at, read.read_at);
      assert.equal((await markRead("MR1", "ASM1")).updated_count, 0, "second /read is a no-op");

      // The MR reading their side never clears the ASM's unread message.
      assert.equal((await threadWith("ASM1", "MR1")).unread_count, 1);
      assert.equal((await markRead("ASM1", "MR1")).updated_count, 1);
      assert.equal((await threads("ASM1")).total_unread_count, 0);
    });

    it("an ASM keeps each MR's thread and unread count separate, newest conversation first", async () => {
      await send("MR2", "ASM1", { body: "Stock-out at Pharmacy Do2" });
      await send("MR2", "ASM1", { body: "Also need route change Friday" });
      await send("MR1", "ASM1", { body: "Reached the clinic" });

      let view = await threads("ASM1");
      assert.deepEqual(view.items.map((t) => [t.peer.full_name, t.unread_count]), [["MR1", 1], ["MR2", 2], ["MR4", 0]]);
      assert.equal(view.total_unread_count, 3);
      assert.equal(view.items[1]!.last_message!.body, "Also need route change Friday");
      assert.equal(view.items[2]!.last_message, null);

      assert.equal((await markRead("ASM1", "MR2")).updated_count, 2);
      view = await threads("ASM1");
      assert.deepEqual(view.items.map((t) => [t.peer.full_name, t.unread_count]), [["MR1", 1], ["MR2", 0], ["MR4", 0]]);
      assert.equal(view.total_unread_count, 1);

      // Each MR's own thread holds only their conversation.
      const mr2Thread = await list("MR2", "ASM1");
      assert.ok(mr2Thread.items.every((m) => [m.sender_id, m.recipient_id].includes(h.uid("MR2"))));
      assert.equal(mr2Thread.items.length, 2);
      const asmMr2 = await list("ASM1", "MR2");
      assert.deepEqual(asmMr2.items.map((m) => m.body), ["Also need route change Friday", "Stock-out at Pharmacy Do2"]);
    });
  });

  describe("idempotent retries and validation", () => {
    it("the same client_uuid to the same peer stores one row (201, then 200 with the same message)", async () => {
      const clientUuid = randomUUID();
      const created = await send("MR1", "ASM1", { body: "Retry me", client_uuid: clientUuid }, 201);
      const replay = await send("MR1", "ASM1", { body: "Retry me", client_uuid: clientUuid }, 200);
      assert.deepEqual(replay, created);
      assert.equal(created.client_uuid, clientUuid);
      const rows = await h.owner<{ n: number }>("SELECT count(*)::int AS n FROM public.direct_messages WHERE client_uuid = $1", [clientUuid]);
      assert.equal(rows[0]!.n, 1);

      // The key is per sender: another sender may use the same client_uuid.
      const other = await send("MR2", "ASM1", { body: "Same key, other sender", client_uuid: clientUuid }, 201);
      assert.notEqual(other.id, created.id);
    });

    it("reusing a client_uuid for a different recipient is a 409", async () => {
      const clientUuid = randomUUID();
      await send("ASM1", "MR1", { body: "For MR1", client_uuid: clientUuid }, 201);
      fails(await call("ASM1", "POST", `/api/messages/threads/${h.uid("MR2")}`, { body: "For MR2", client_uuid: clientUuid }), 409, "DM_CLIENT_UUID_CONFLICT");
      const rows = await h.owner<{ n: number }>("SELECT count(*)::int AS n FROM public.direct_messages WHERE client_uuid = $1", [clientUuid]);
      assert.equal(rows[0]!.n, 1);
    });

    it("rejects blank, oversized, malformed and mass-assigned bodies with 400; trims the text it stores", async () => {
      const path = `/api/messages/threads/${h.uid("ASM1")}`;
      const before = (await h.owner<{ n: number }>("SELECT count(*)::int AS n FROM public.direct_messages"))[0]!.n;
      for (const body of [
        { body: "" },
        { body: "   \n\t " },
        { body: "x".repeat(2001) },
        {},
        { body: 42 },
        { body: "hi", sender_id: h.uid("ASM1") },
        { body: "hi", recipient_id: h.uid("MR2") },
        { body: "hi", read_at: new Date().toISOString() },
        { body: "hi", client_uuid: "not-a-uuid" },
      ]) {
        fails(await call("MR1", "POST", path, body), 400, "VALIDATION_ERROR");
      }
      fails(await call("MR1", "POST", "/api/messages/threads/not-a-uuid", { body: "hi" }), 400, "VALIDATION_ERROR");
      fails(await call("MR1", "GET", "/api/messages/threads/not-a-uuid"), 400, "VALIDATION_ERROR");
      fails(await call("MR1", "POST", `${path}/read`, { anything: true }), 400, "VALIDATION_ERROR");
      const afterCount = (await h.owner<{ n: number }>("SELECT count(*)::int AS n FROM public.direct_messages"))[0]!.n;
      assert.equal(afterCount, before, "nothing was stored");

      assert.equal((await send("MR1", "ASM1", { body: "  padded  " })).body, "padded");
      assert.equal((await send("MR1", "ASM1", { body: "y".repeat(2000) })).body.length, 2000);
    });

    it("keyset pagination returns non-overlapping newest-first pages and a null cursor on the last page", async () => {
      const sent: string[] = [];
      for (let i = 1; i <= 5; i += 1) {
        sent.push((await send(i % 2 === 0 ? "ASM1" : "MR4", i % 2 === 0 ? "MR4" : "ASM1", { body: `page msg ${i}` })).id);
      }
      const page1 = await list("ASM1", "MR4", "?limit=2");
      const page2 = await list("ASM1", "MR4", `?limit=2&cursor=${page1.next_cursor}`);
      const page3 = await list("ASM1", "MR4", `?limit=2&cursor=${page2.next_cursor}`);
      assert.deepEqual(page1.items.map((m) => m.body), ["page msg 5", "page msg 4"]);
      assert.deepEqual(page2.items.map((m) => m.body), ["page msg 3", "page msg 2"]);
      assert.deepEqual(page3.items.map((m) => m.body), ["page msg 1"]);
      assert.equal(page1.next_cursor, page1.items[1]!.id);
      assert.equal(page3.next_cursor, null);
      assert.deepEqual([...page1.items, ...page2.items, ...page3.items].map((m) => m.id), [...sent].reverse());

      // The MR sees the same conversation; a cursor from another conversation yields nothing.
      assert.deepEqual((await list("MR4", "ASM1")).items.map((m) => m.id), [...sent].reverse());
      const foreignCursor = (await list("ASM1", "MR1")).items[0]!.id;
      assert.deepEqual((await list("ASM1", "MR4", `?cursor=${foreignCursor}`)).items, []);

      for (const qs of ["?limit=0", "?limit=101", "?cursor=nope", "?search=x"]) {
        fails(await call("ASM1", "GET", `/api/messages/threads/${h.uid("MR4")}${qs}`), 400, "VALIDATION_ERROR");
      }
    });
  });

  describe("roles, hierarchy and RLS", () => {
    it("RBM, Senior Manager and CEO are refused on every /api/messages endpoint", async () => {
      for (const who of ["RBM1", "RBM2", "SM", "CEO"]) {
        const peer = h.uid("MR1");
        fails(await call(who, "GET", "/api/messages/threads"), 403, "FORBIDDEN");
        fails(await call(who, "GET", `/api/messages/threads/${peer}`), 403, "FORBIDDEN");
        fails(await call(who, "POST", `/api/messages/threads/${peer}`, { body: "hello" }), 403, "FORBIDDEN");
        fails(await call(who, "POST", `/api/messages/threads/${peer}/read`), 403, "FORBIDDEN");
      }
      fails(await call(null, "GET", "/api/messages/threads"), 401, "UNAUTHORIZED");
    });

    it("an MR can reach only their own ASM: not their RBM, the CEO, a sibling MR, another ASM, or themselves", async () => {
      const blocked: Array<[string, number, string]> = [
        ["RBM1", 403, "DM_PEER_NOT_ALLOWED"], // visible management chain, wrong role
        ["SM", 403, "DM_PEER_NOT_ALLOWED"],
        ["CEO", 403, "DM_PEER_NOT_ALLOWED"],
        ["MR1", 403, "DM_PEER_NOT_ALLOWED"], // self
        ["MR2", 404, "DM_PEER_NOT_FOUND"], // sibling MR: invisible under users RLS
        ["MR3", 404, "DM_PEER_NOT_FOUND"],
        ["ASM2", 404, "DM_PEER_NOT_FOUND"],
        ["RBM2", 404, "DM_PEER_NOT_FOUND"],
      ];
      for (const [peer, status, code] of blocked) {
        const path = `/api/messages/threads/${h.uid(peer)}`;
        fails(await call("MR1", "POST", path, { body: "hello" }), status, code);
        fails(await call("MR1", "GET", path), status, code);
        fails(await call("MR1", "POST", `${path}/read`), status, code);
      }
      fails(await call("MR1", "POST", `/api/messages/threads/${randomUUID()}`, { body: "hello" }), 404, "DM_PEER_NOT_FOUND");
    });

    it("an ASM can reach only their own MRs: not their RBM, another ASM, or another ASM's MR", async () => {
      for (const [peer, status, code] of [
        ["RBM1", 403, "DM_PEER_NOT_ALLOWED"],
        ["CEO", 403, "DM_PEER_NOT_ALLOWED"],
        ["MR3", 404, "DM_PEER_NOT_FOUND"],
        ["ASM2", 404, "DM_PEER_NOT_FOUND"],
      ] as const) {
        fails(await call("ASM1", "POST", `/api/messages/threads/${h.uid(peer)}`, { body: "hello" }), status, code);
        fails(await call("ASM1", "GET", `/api/messages/threads/${h.uid(peer)}`), status, code);
      }
      // ASM2 cannot open ASM1's conversation with MR1 from the other side either.
      fails(await call("ASM2", "GET", `/api/messages/threads/${h.uid("MR1")}`), 404, "DM_PEER_NOT_FOUND");
    });

    it("RLS: outsiders read nothing of the MR1 <-> ASM1 conversation, even with raw SQL as app_request", async () => {
      const pairSql = "SELECT count(*)::int AS n FROM public.direct_messages WHERE sender_id IN ($1, $2) AND recipient_id IN ($1, $2)";
      const pair = [h.uid("MR1"), h.uid("ASM1")];
      const total = (await h.owner<{ n: number }>(pairSql, pair))[0]!.n;
      assert.ok(total >= 4);
      assert.equal((await h.as("MR1", (c) => c.query<{ n: number }>(pairSql, pair))).rows[0]!.n, total);
      assert.equal((await h.as("ASM1", (c) => c.query<{ n: number }>(pairSql, pair))).rows[0]!.n, total);
      for (const who of ["MR2", "MR3", "ASM2", "RBM1", "SM", "CEO"]) {
        const { rows } = await h.as(who, (c) => c.query<{ n: number }>(pairSql, pair));
        assert.equal(rows[0]!.n, 0, `${who} must not read MR1 <-> ASM1`);
      }
      for (const who of ["RBM1", "SM", "CEO"]) {
        const { rows } = await h.as(who, (c) => c.query<{ n: number }>("SELECT count(*)::int AS n FROM public.direct_messages"));
        assert.equal(rows[0]!.n, 0, `${who} reads no direct message at all`);
      }
    });

    it("RLS: only the recipient stamps read_at; body / parties are never updatable; nobody deletes", async () => {
      const [unread] = await h.owner<{ id: string }>(
        "INSERT INTO public.direct_messages (sender_id, recipient_id, body) VALUES ($1, $2, 'unread probe') RETURNING id",
        [h.uid("MR1"), h.uid("ASM1")],
      );
      const id = unread!.id;
      const readAtOf = async () => (await h.owner<{ read_at: Date | null }>("SELECT read_at FROM public.direct_messages WHERE id = $1", [id]))[0]!.read_at;

      const bySender = await h.as("MR1", (c) => c.query("UPDATE public.direct_messages SET read_at = now() WHERE id = $1", [id]));
      assert.equal(bySender.rowCount, 0, "the sender cannot mark their own message read");
      const byOutsider = await h.as("ASM2", (c) => c.query("UPDATE public.direct_messages SET read_at = now() WHERE id = $1", [id]));
      assert.equal(byOutsider.rowCount, 0);
      assert.equal(await readAtOf(), null);

      await denied(h.as("ASM1", (c) => c.query("UPDATE public.direct_messages SET body = 'edited' WHERE id = $1", [id])), /permission denied/);
      await denied(h.as("ASM1", (c) => c.query("UPDATE public.direct_messages SET recipient_id = $2 WHERE id = $1", [id, h.uid("MR2")])), /permission denied/);
      await denied(h.as("MR1", (c) => c.query("UPDATE public.direct_messages SET sender_id = $2 WHERE id = $1", [id, h.uid("MR2")])), /permission denied/);
      await denied(h.as("MR1", (c) => c.query("DELETE FROM public.direct_messages WHERE id = $1", [id])), /permission denied/);
      await denied(h.as("ASM1", (c) => c.query("DELETE FROM public.direct_messages WHERE id = $1", [id])), /permission denied/);

      const byRecipient = await h.as("ASM1", (c) => c.query("UPDATE public.direct_messages SET read_at = now() WHERE id = $1", [id]));
      assert.equal(byRecipient.rowCount, 1);
      assert.notEqual(await readAtOf(), null);
      const [still] = await h.owner<{ body: string }>("SELECT body FROM public.direct_messages WHERE id = $1", [id]);
      assert.equal(still!.body, "unread probe");
    });

    it("RLS: raw INSERTs as app_request cannot forge a sender, pick a non-direct recipient, or set server columns", async () => {
      const insert = "INSERT INTO public.direct_messages (sender_id, recipient_id, body) VALUES ($1, $2, 'forged')";
      const rls = /row-level security/;
      await denied(h.as("MR2", (c) => c.query(insert, [h.uid("MR1"), h.uid("ASM1")])), rls); // spoofed sender
      await denied(h.as("MR1", (c) => c.query(insert, [h.uid("MR1"), h.uid("RBM1")])), rls);
      await denied(h.as("MR1", (c) => c.query(insert, [h.uid("MR1"), h.uid("ASM2")])), rls);
      await denied(h.as("MR3", (c) => c.query(insert, [h.uid("MR3"), h.uid("ASM1")])), rls);
      await denied(h.as("ASM1", (c) => c.query(insert, [h.uid("ASM1"), h.uid("MR3")])), rls);
      await denied(h.as("ASM1", (c) => c.query(insert, [h.uid("ASM1"), h.uid("RBM1")])), rls);
      await denied(h.as("RBM1", (c) => c.query(insert, [h.uid("RBM1"), h.uid("ASM1")])), rls);
      await denied(h.as("CEO", (c) => c.query(insert, [h.uid("CEO"), h.uid("MR1")])), rls);
      await denied(
        h.as("MR1", (c) =>
          c.query("INSERT INTO public.direct_messages (sender_id, recipient_id, body, read_at) VALUES ($1, $2, 'x', now())", [h.uid("MR1"), h.uid("ASM1")]),
        ),
        /permission denied/,
      );
      await denied(
        h.as("MR1", (c) =>
          c.query("INSERT INTO public.direct_messages (sender_id, recipient_id, body, created_at) VALUES ($1, $2, 'x', now() - interval '1 day')", [h.uid("MR1"), h.uid("ASM1")]),
        ),
        /permission denied/,
      );

      await h.setStatus("ASM1", "SUSPENDED");
      try {
        await denied(h.as("MR1", (c) => c.query(insert, [h.uid("MR1"), h.uid("ASM1")])), rls);
      } finally {
        await h.setStatus("ASM1", "ACTIVE");
      }
      const { rowCount } = await h.as("MR1", (c) => c.query(insert, [h.uid("MR1"), h.uid("ASM1")]));
      assert.equal(rowCount, 1, "the direct pair itself is allowed");
    });

    it("app_reporting, app_import_matcher, app_admin and the Supabase API roles hold zero privileges on direct_messages", async () => {
      const rows = await h.owner<{ role: string; table_priv: boolean; column_priv: boolean }>(
        `SELECT r AS role,
                has_table_privilege(r, 'public.direct_messages', 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER') AS table_priv,
                has_any_column_privilege(r, 'public.direct_messages', 'SELECT, INSERT, UPDATE, REFERENCES') AS column_priv
         FROM unnest(ARRAY['app_reporting', 'app_import_matcher', 'app_admin', 'anon', 'authenticated', 'service_role']) AS r
         WHERE EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r)`,
      );
      assert.ok(rows.some((r) => r.role === "app_reporting"));
      for (const r of rows) assert.deepEqual(r, { role: r.role, table_priv: false, column_priv: false });

      await assert.rejects(
        h.database.pg.transaction(async (tx) => {
          await tx.query("SET LOCAL ROLE app_reporting");
          await tx.query("SELECT 1 FROM public.direct_messages LIMIT 1");
        }),
        /permission denied/,
      );
      const [forced] = await h.owner<{ ok: boolean }>(
        "SELECT relrowsecurity AND relforcerowsecurity AS ok FROM pg_class WHERE oid = 'public.direct_messages'::regclass",
      );
      assert.equal(forced!.ok, true);
      const views = await h.owner<{ n: number }>("SELECT count(*)::int AS n FROM pg_views WHERE definition ILIKE '%direct_messages%'");
      assert.equal(views[0]!.n, 0, "no view (reporting or otherwise) exposes direct messages");
    });

    it("direct messages never write notifications and carry no trigger", async () => {
      assert.equal(await countNotifications(), notificationsBefore);
      const [triggers] = await h.owner<{ n: number }>(
        "SELECT count(*)::int AS n FROM pg_trigger WHERE tgrelid = 'public.direct_messages'::regclass AND NOT tgisinternal",
      );
      assert.equal(triggers!.n, 0);
      await h.push.settle();
      assert.equal(h.pushes.length, pushesBefore, "no push was dispatched");
    });
  });
});

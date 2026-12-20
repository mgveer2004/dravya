import type { DirectMessage, DirectMessageThreadsResponse } from "@dravya/shared";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { ApiError, NetworkError } from "../src/api/errors";
import {
  afterSendFailure,
  chatEmptyText,
  clearThreadUnread,
  composerPlaceholder,
  describeLoadError,
  describeSendError,
  formatBubbleTimestamp,
  formatThreadTimestamp,
  hasUnreadIncomingMessages,
  initialsOf,
  markIncomingRead,
  MESSAGES_ROLE_CONFIG,
  messageThreadHref,
  mergeMessages,
  OFFLINE_SEND_MESSAGE,
  onDraftChanged,
  prepareSend,
} from "../src/features/messages/messages-model";

const root = fileURLToPath(new URL("../src", import.meta.url));
const read = (path: string) => readFileSync(join(root, path), "utf8");

const MR = "11111111-1111-4111-8111-111111111111";
const ASM = "22222222-2222-4222-8222-222222222222";

let seq = 0;
function msg(overrides: Partial<DirectMessage> & { created_at: string }): DirectMessage {
  seq += 1;
  return {
    id: `00000000-0000-4000-8000-${String(seq).padStart(12, "0")}`,
    sender_id: ASM,
    recipient_id: MR,
    body: `message ${seq}`,
    client_uuid: null,
    read_at: null,
    ...overrides,
  };
}

describe("mergeMessages", () => {
  const m1 = msg({ created_at: "2026-12-19T10:00:00.000Z" });
  const m2 = msg({ created_at: "2026-12-19T10:01:00.000Z", sender_id: MR, recipient_id: ASM });
  const m3 = msg({ created_at: "2026-12-19T10:02:00.000Z" });
  const m4 = msg({ created_at: "2026-12-19T10:03:00.000Z", sender_id: MR, recipient_id: ASM });

  it("dedupes by id and keeps newest-first order across live polls, sent messages and older pages", () => {
    const older = [m2, m1];
    const livePoll = [m3, m2];
    const sent = [m4];
    const merged = mergeMessages(older, livePoll, sent);
    assert.deepEqual(
      merged.map((m) => m.id),
      [m4.id, m3.id, m2.id, m1.id],
    );
  });

  it("lets the later list win for a duplicated id (a fresh poll updates read_at)", () => {
    const readCopy = { ...m2, read_at: "2026-12-19T10:05:00.000Z" };
    const merged = mergeMessages([m2], [readCopy]);
    assert.equal(merged.length, 1);
    assert.equal(merged[0]!.read_at, readCopy.read_at);
  });

  it("breaks created_at ties by id descending, like the API", () => {
    const a = msg({ created_at: "2026-12-19T11:00:00.000Z" });
    const b = msg({ created_at: "2026-12-19T11:00:00.000Z" });
    assert.deepEqual(
      mergeMessages([a, b]).map((m) => m.id),
      [b.id, a.id],
    );
  });

  it("returns an empty list for no input", () => {
    assert.deepEqual(mergeMessages(), []);
    assert.deepEqual(mergeMessages([], []), []);
  });
});

describe("hasUnreadIncomingMessages / markIncomingRead", () => {
  const incomingUnread = msg({ created_at: "2026-12-19T09:00:00.000Z" });
  const incomingRead = msg({ created_at: "2026-12-19T09:01:00.000Z", read_at: "2026-12-19T09:02:00.000Z" });
  const ownUnread = msg({ created_at: "2026-12-19T09:03:00.000Z", sender_id: MR, recipient_id: ASM });

  it("is true only for a peer-sent message with read_at === null", () => {
    assert.equal(hasUnreadIncomingMessages([incomingUnread], MR), true);
    assert.equal(hasUnreadIncomingMessages([incomingRead, ownUnread], MR), false);
    assert.equal(hasUnreadIncomingMessages([], MR), false);
  });

  it("is false without a signed-in user", () => {
    assert.equal(hasUnreadIncomingMessages([incomingUnread], null), false);
  });

  it("stamps only incoming unread messages", () => {
    const stamped = markIncomingRead([incomingUnread, incomingRead, ownUnread], MR, "2026-12-19T09:10:00.000Z");
    assert.equal(stamped[0]!.read_at, "2026-12-19T09:10:00.000Z");
    assert.equal(stamped[1]!.read_at, incomingRead.read_at);
    assert.equal(stamped[2]!.read_at, null);
    assert.equal(hasUnreadIncomingMessages(stamped, MR), false);
  });

  it("clearThreadUnread zeroes one peer and recomputes the total", () => {
    const other = "33333333-3333-4333-8333-333333333333";
    const threads: DirectMessageThreadsResponse = {
      items: [
        { peer: { id: ASM, full_name: "Asha Mehta", role: "ASM" }, last_message: null, unread_count: 3 },
        { peer: { id: other, full_name: "Other", role: "ASM" }, last_message: null, unread_count: 2 },
      ],
      total_unread_count: 5,
    };
    const cleared = clearThreadUnread(threads, ASM);
    assert.equal(cleared.items[0]!.unread_count, 0);
    assert.equal(cleared.items[1]!.unread_count, 2);
    assert.equal(cleared.total_unread_count, 2);
  });
});

describe("idempotent client_uuid drafts", () => {
  const uuids = () => {
    let n = 0;
    return () => `uuid-${++n}`;
  };

  it("a retry of the same text after a failure reuses the same client_uuid", () => {
    const next = uuids();
    const first = prepareSend(null, "  Hello sir  ", next);
    assert.deepEqual(first, { body: "Hello sir", clientUuid: "uuid-1" });
    const pending = afterSendFailure(first, new NetworkError(false));
    const retry = prepareSend(pending, "Hello sir", next);
    assert.equal(retry.clientUuid, "uuid-1");
  });

  it("edited text gets a fresh client_uuid", () => {
    const next = uuids();
    const first = prepareSend(null, "Hello", next);
    const edited = prepareSend(afterSendFailure(first, new NetworkError(true)), "Hello sir", next);
    assert.equal(edited.clientUuid, "uuid-2");
  });

  it("resets after success (pending = null) and when the draft is cleared", () => {
    const next = uuids();
    const first = prepareSend(null, "Hi", next);
    // Success: the hook drops the pending attempt.
    assert.equal(prepareSend(null, "Hi", next).clientUuid, "uuid-2");
    assert.equal(onDraftChanged(first, "   "), null);
    assert.equal(onDraftChanged(first, "Hi there"), first);
  });

  it("drops the attempt when the server rejects its client_uuid", () => {
    const attempt = { body: "Hi", clientUuid: "uuid-1" };
    assert.equal(afterSendFailure(attempt, new ApiError(409, "DM_CLIENT_UUID_CONFLICT")), null);
    assert.equal(afterSendFailure(attempt, new ApiError(500, "INTERNAL")), attempt);
  });

  it("explains an offline failure without losing the text", () => {
    assert.equal(describeSendError(new NetworkError(false)), OFFLINE_SEND_MESSAGE);
    assert.match(describeSendError(new ApiError(429, "RATE_LIMITED")), /Wait a moment/);
    assert.match(describeSendError(new Error("boom")), /Tap Send to retry/);
  });
});

describe("timestamps and initials (IST)", () => {
  const now = new Date("2026-12-19T17:10:00.000Z"); // 19 Dec, 10:40 PM IST

  it("formats thread previews as time today, Yesterday, or a short date", () => {
    assert.equal(formatThreadTimestamp("2026-12-19T17:12:00.000Z", now), "10:42 PM");
    assert.equal(formatThreadTimestamp("2026-12-18T10:00:00.000Z", now), "Yesterday");
    assert.equal(formatThreadTimestamp("2026-12-17T10:00:00.000Z", now), "17 Dec");
    assert.equal(formatThreadTimestamp("2025-12-17T10:00:00.000Z", now), "17 Dec 2025");
    assert.equal(formatThreadTimestamp("garbage", now), "");
  });

  it("uses the IST calendar day, not UTC", () => {
    // 18 Dec 19:00 UTC is already 19 Dec 00:30 IST.
    assert.equal(formatThreadTimestamp("2026-12-18T19:00:00.000Z", now), "12:30 AM");
  });

  it("formats bubbles with the day for anything before today", () => {
    assert.equal(formatBubbleTimestamp("2026-12-19T17:12:00.000Z", now), "10:42 PM");
    assert.equal(formatBubbleTimestamp("2026-12-18T10:00:00.000Z", now), "Yesterday, 3:30 PM");
    assert.equal(formatBubbleTimestamp("2026-12-17T10:00:00.000Z", now), "17 Dec, 3:30 PM");
  });

  it("builds up to two initials", () => {
    assert.equal(initialsOf("Asha Mehta"), "AM");
    assert.equal(initialsOf("  ravi  kumar singh "), "RS");
    assert.equal(initialsOf("Neha"), "N");
    assert.equal(initialsOf(""), "?");
  });
});

describe("Bell (Alerts) vs Messages tab split", () => {
  it("the Home bell opens the Alerts Stack screen through useGuardedNavigate", () => {
    const topBar = read("features/home/home-top-bar.tsx");
    assert.match(topBar, /const open = useGuardedNavigate\(\);/);
    assert.match(topBar, /onPress=\{\(\) => open\("\/\(mr\)\/notifications"\)\}/);
    assert.equal(topBar.includes("(tabs)/notifications"), false);
  });

  it("Alerts is an MR Stack screen with Back, not a tab", () => {
    const alerts = read("app/(mr)/notifications.tsx");
    assert.match(alerts, /<NotificationsView showBack title="Alerts" \/>/);
    const tabFiles = readdirSync(join(root, "app", "(mr)", "(tabs)"));
    assert.equal(tabFiles.includes("notifications.tsx"), false);
    assert.equal(tabFiles.includes("messages.tsx"), true);
  });

  it("the center tab is Messages with the DM unread badge, never the alerts count", () => {
    const layout = read("app/(mr)/(tabs)/_layout.tsx");
    assert.match(layout, /name="messages"/);
    assert.match(layout, /title: "Messages"/);
    assert.match(layout, /const dmUnread = useDmUnreadCount\(\);/);
    assert.equal(layout.includes("useUnreadCount"), false);
    assert.equal(layout.includes('name="notifications"'), false);
  });

  it("useDmUnreadCount reads total_unread_count from the DM threads query", () => {
    const hooks = read("features/messages/use-messages.ts");
    const model = read("features/messages/messages-model.ts");
    assert.match(hooks, /useMessageThreads\(\)\.data\?\.total_unread_count \?\? 0/);
    assert.match(model, /threads: \(userId: string \| null\) => \["messages", "threads", userId\] as const/);
  });

  it("the thread list opens chats through useGuardedNavigate and ThreadCard passes onPress straight through", () => {
    const list = read("features/messages/messages-list-screen.tsx");
    const card = read("features/messages/components/thread-card.tsx");
    assert.match(list, /const open = useGuardedNavigate\(\);/);
    assert.match(list, /open\(messageThreadHref\(threadBasePath, item\.peer\.id\) as Href\)/);
    assert.match(list, /role = "MR", threadBasePath = MESSAGES_ROLE_CONFIG\[role\]\.threadBasePath/);
    assert.equal(messageThreadHref(MESSAGES_ROLE_CONFIG.MR.threadBasePath, ASM), `/(mr)/messages/${ASM}`);
    assert.match(card, /onPress=\{onPress\}/);
    assert.equal(card.includes("useSinglePress("), false);
  });
});

describe("one Messages feature for MR and ASM", () => {
  it("MR keeps its original copy, routes and composer hint by default", () => {
    const mr = MESSAGES_ROLE_CONFIG.MR;
    assert.equal(mr.listSubtitle, "Direct chat with your ASM");
    assert.equal(mr.emptyTitle, "No assigned ASM found yet");
    assert.equal(mr.emptyMessage, "Once you are assigned to an Area Sales Manager, you can chat with them here.");
    assert.equal(mr.chatBackFallback, "/(mr)/(tabs)/messages");
    assert.equal(mr.peerFallbackName, "Your ASM");
    assert.equal(mr.peerFallbackRole, "ASM");
    assert.equal(chatEmptyText("MR", undefined), "Say hi to your ASM — messages here are private between you and your ASM.");
    assert.equal(chatEmptyText("MR", "Asha Mehta"), "Say hi to Asha Mehta — messages here are private between you and your ASM.");
    assert.equal(composerPlaceholder("MR", "Asha Mehta"), "Message your ASM...");
  });

  it("the MR routes still render the screens with no props", () => {
    assert.match(read("app/(mr)/(tabs)/messages.tsx"), /<MessagesListScreen \/>/);
    assert.match(read("app/(mr)/messages/[peerId].tsx"), /<ChatScreen peerId=\{oneParam\(params\.peerId\)\} \/>/);
    assert.match(read("features/messages/chat-screen.tsx"), /role = "MR", backFallback = MESSAGES_ROLE_CONFIG\[role\]\.chatBackFallback/);
    assert.match(read("features/messages/components/chat-composer.tsx"), /placeholder = "Message your ASM\.\.\."/);
  });

  it("ASM gets team copy and /(asm) chat routes", () => {
    const asm = MESSAGES_ROLE_CONFIG.ASM;
    assert.equal(asm.listSubtitle, "Direct chat with your team");
    assert.equal(`${asm.emptyTitle}. ${asm.emptyMessage}`, "No assigned MRs found yet. Once MRs are assigned to your area, you can message them here.");
    assert.equal(messageThreadHref(asm.threadBasePath, MR), `/(asm)/messages/${MR}`);
    assert.equal(asm.chatBackFallback, "/(asm)/(tabs)/messages");
    assert.equal(asm.peerFallbackName, "Your MR");
    assert.equal(asm.peerFallbackRole, "MR");
    assert.equal(chatEmptyText("ASM", undefined), "Say hi to your MR — Messages here are private between you and this MR.");
    assert.equal(composerPlaceholder("ASM", "Ravi Kumar"), "Message Ravi Kumar...");
    assert.equal(composerPlaceholder("ASM", null), "Message your MR...");
  });

  it("the ASM routes pass role, thread base path and back fallback", () => {
    assert.match(read("app/(asm)/(tabs)/messages.tsx"), /<MessagesListScreen role="ASM" threadBasePath="\/\(asm\)\/messages" \/>/);
    assert.match(read("app/(asm)/messages/[peerId].tsx"), /<ChatScreen peerId=\{oneParam\(params\.peerId\)\} role="ASM" backFallback="\/\(asm\)\/\(tabs\)\/messages" \/>/);
  });

  it("ASM Messages is the center tab with the DM unread badge", () => {
    const layout = read("app/(asm)/(tabs)/_layout.tsx");
    const order = [...layout.matchAll(/name="(\w+)"/g)].map((m) => m[1]);
    assert.deepEqual(order, ["index", "routes", "messages", "approvals", "team"]);
    assert.match(layout, /const dmUnread = useDmUnreadCount\(\);/);
    assert.match(layout, /tabBarBadge: dmUnread > 0/);
    assert.equal(layout.includes("useUnreadCount"), false);
  });

  it("pair / inactive errors are role-neutral", () => {
    assert.equal(describeSendError(new ApiError(404, "DM_PEER_NOT_FOUND")), "This team member is no longer active. Your message was not sent.");
    assert.equal(describeSendError(new ApiError(403, "DM_PEER_NOT_ALLOWED")), "You can only message your direct reporting manager or team members.");
    assert.equal(describeLoadError(new ApiError(403, "DM_PEER_NOT_ALLOWED")), "You can only message your direct reporting manager or team members.");
  });
});

describe("messages feature stays online-only REST", () => {
  const dir = join(root, "features", "messages");
  const files = (readdirSync(dir, { recursive: true }) as string[])
    .filter((file) => /\.tsx?$/.test(file))
    .map((file) => ({ file, source: readFileSync(join(dir, file), "utf8") }));

  it("has source files to scan", () => {
    assert.ok(files.length >= 5);
  });

  it("never opens a WebSocket", () => {
    assert.deepEqual(files.filter(({ source }) => /WebSocket/.test(source)).map(({ file }) => file), []);
  });

  it("never touches the offline outbox", () => {
    const outbox = /local_outbox_queue|enqueue|storage\/outbox|SYNC_EVENT_TYPES/;
    assert.deepEqual(files.filter(({ source }) => outbox.test(source)).map(({ file }) => file), []);
  });

  it("never nests a navigationGate lock", () => {
    assert.deepEqual(files.filter(({ source }) => /navigationGate|useSinglePress\(/.test(source)).map(({ file }) => file), []);
  });

  it("polls the open conversation only while focused and online", () => {
    const hooks = read("features/messages/use-messages.ts");
    assert.match(hooks, /refetchInterval: isFocused && isOnline === true \? THREAD_POLL_MS : false/);
  });
});

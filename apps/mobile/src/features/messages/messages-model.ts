import type { DirectMessage, DirectMessageThreadsResponse } from "@dravya/shared";
import { ApiError, NetworkError } from "../../api/errors";
import { addIstDays, formatIstTime, getCurrentIstDateString } from "../../utils/ist-date";

/** Messages per page for the live window and for every "Load older messages" page. */
export const MESSAGE_PAGE_SIZE = 50;
/** Live poll interval while the conversation is focused and online. */
export const THREAD_POLL_MS = 6_000;

export type MessagesRole = "MR" | "ASM";

/** Per-role copy and routes for the shared Messages screens; the MR values are the original MR-only strings. */
export const MESSAGES_ROLE_CONFIG = {
  MR: {
    listSubtitle: "Direct chat with your ASM",
    emptyTitle: "No assigned ASM found yet",
    emptyMessage: "Once you are assigned to an Area Sales Manager, you can chat with them here.",
    threadBasePath: "/(mr)/messages",
    chatBackFallback: "/(mr)/(tabs)/messages",
    peerFallbackName: "Your ASM",
    peerFallbackRole: "ASM",
    emptyChatPeer: "your ASM",
    privacyNote: "messages here are private between you and your ASM.",
  },
  ASM: {
    listSubtitle: "Direct chat with your team",
    emptyTitle: "No assigned MRs found yet",
    emptyMessage: "Once MRs are assigned to your area, you can message them here.",
    threadBasePath: "/(asm)/messages",
    chatBackFallback: "/(asm)/(tabs)/messages",
    peerFallbackName: "Your MR",
    peerFallbackRole: "MR",
    emptyChatPeer: "your MR",
    privacyNote: "Messages here are private between you and this MR.",
  },
} as const satisfies Record<MessagesRole, Record<string, string>>;

/** The chat route for one peer under the role's thread base path. */
export function messageThreadHref(threadBasePath: string, peerId: string): string {
  return `${threadBasePath}/${peerId}`;
}

/** Empty-conversation line: who to greet and the privacy note. */
export function chatEmptyText(role: MessagesRole, peerFullName: string | null | undefined): string {
  const config = MESSAGES_ROLE_CONFIG[role];
  return `Say hi to ${peerFullName ?? config.emptyChatPeer} — ${config.privacyNote}`;
}

/** Composer hint: the MR always writes to their ASM; an ASM sees which MR the message goes to. */
export function composerPlaceholder(role: MessagesRole, peerFullName: string | null | undefined): string {
  if (role === "MR") return "Message your ASM...";
  return peerFullName ? `Message ${peerFullName}...` : "Message your MR...";
}

export const messagesQueryKeys = {
  threads: (userId: string | null) => ["messages", "threads", userId] as const,
  thread: (userId: string | null, peerId: string) => ["messages", "thread", userId, peerId] as const,
};

const instant = (iso: string): number => {
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? 0 : ms;
};

/** Newest first (the API order): created_at DESC, then id DESC. */
function newestFirst(a: DirectMessage, b: DirectMessage): number {
  const diff = instant(b.created_at) - instant(a.created_at);
  if (diff !== 0) return diff;
  return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
}

/**
 * Merges message lists, deduplicated by `id`, newest first (inverted FlatList order). For a duplicated id the copy in
 * a later list wins, so pass the freshest source last (e.g. older pages, then the live poll, then a just-sent message).
 */
export function mergeMessages(...lists: readonly (readonly DirectMessage[])[]): DirectMessage[] {
  const byId = new Map<string, DirectMessage>();
  for (const list of lists) for (const message of list) byId.set(message.id, message);
  return [...byId.values()].sort(newestFirst);
}

/** True when the peer has sent `myUserId` at least one message that is still unread. */
export function hasUnreadIncomingMessages(items: readonly DirectMessage[], myUserId: string | null): boolean {
  if (myUserId === null) return false;
  return items.some((m) => m.recipient_id === myUserId && m.sender_id !== myUserId && m.read_at === null);
}

/** Applies a successful POST /read locally: every unread message addressed to `myUserId` gets `readAt`. */
export function markIncomingRead(items: readonly DirectMessage[], myUserId: string, readAt: string): DirectMessage[] {
  return items.map((m) => (m.recipient_id === myUserId && m.read_at === null ? { ...m, read_at: readAt } : m));
}

/** Zeroes one peer's unread count in the thread list (and its share of the total) right after a successful POST /read. */
export function clearThreadUnread(threads: DirectMessageThreadsResponse, peerId: string): DirectMessageThreadsResponse {
  const items = threads.items.map((t) => (t.peer.id === peerId && t.unread_count > 0 ? { ...t, unread_count: 0 } : t));
  return { items, total_unread_count: items.reduce((sum, t) => sum + t.unread_count, 0) };
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;

/** IST day label: `Today`, `Yesterday`, `18 Dec`, or `18 Dec 2025` for another year. */
function istDayLabel(iso: string, now: Date): string {
  const day = getCurrentIstDateString(new Date(instant(iso)));
  const today = getCurrentIstDateString(now);
  if (day === today) return "Today";
  if (day === addIstDays(today, -1)) return "Yesterday";
  const [year, month, date] = day.split("-");
  const label = `${Number(date)} ${MONTHS[Number(month) - 1]}`;
  return year === today.slice(0, 4) ? label : `${label} ${year}`;
}

/** Thread list timestamp: `10:42 PM` today, `Yesterday`, otherwise `18 Dec`. */
export function formatThreadTimestamp(iso: string, now: Date = new Date()): string {
  if (Number.isNaN(Date.parse(iso))) return "";
  const day = istDayLabel(iso, now);
  return day === "Today" ? formatIstTime(iso) : day;
}

/** Chat bubble timestamp: `10:42 PM` today, `Yesterday, 10:42 PM`, otherwise `18 Dec, 10:42 PM`. */
export function formatBubbleTimestamp(iso: string, now: Date = new Date()): string {
  if (Number.isNaN(Date.parse(iso))) return "";
  const day = istDayLabel(iso, now);
  return day === "Today" ? formatIstTime(iso) : `${day}, ${formatIstTime(iso)}`;
}

/** Up to two initials for the avatar circle. */
export function initialsOf(fullName: string): string {
  const parts = fullName.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  const first = parts[0]!.charAt(0);
  const last = parts.length > 1 ? parts[parts.length - 1]!.charAt(0) : "";
  return `${first}${last}`.toUpperCase();
}

/** One send attempt: the trimmed text and the `client_uuid` the server dedupes on. */
export type PendingSend = { body: string; clientUuid: string } | null;

/**
 * The attempt for pressing Send with `text`. A retry of the same text after a failure reuses the failed attempt's
 * `client_uuid`, so a send that reached the server before the connection dropped is never stored twice; edited text
 * gets a fresh one (a replayed uuid would return the original, unedited message).
 */
export function prepareSend(pending: PendingSend, text: string, newUuid: () => string): { body: string; clientUuid: string } {
  const body = text.trim();
  if (pending !== null && pending.body === body) return pending;
  return { body, clientUuid: newUuid() };
}

/** The draft changed: clearing it forgets the failed attempt; any other edit keeps it until the next Send decides. */
export function onDraftChanged(pending: PendingSend, text: string): PendingSend {
  return text.trim().length === 0 ? null : pending;
}

/** After a failed send: keep the attempt for an idempotent retry, unless the server rejected its `client_uuid` itself. */
export function afterSendFailure(attempt: { body: string; clientUuid: string }, err: unknown): PendingSend {
  return err instanceof ApiError && err.code === "DM_CLIENT_UUID_CONFLICT" ? null : attempt;
}

export const OFFLINE_SEND_MESSAGE = "No internet connection — message not sent. Tap Send to retry.";

/** User-facing copy for a failed send. The typed text is always kept. */
export function describeSendError(err: unknown): string {
  if (err instanceof NetworkError) return err.timedOut ? "The connection timed out — message not sent. Tap Send to retry." : OFFLINE_SEND_MESSAGE;
  if (err instanceof ApiError) {
    switch (err.code) {
      case "DM_PEER_NOT_FOUND":
        return "This team member is no longer active. Your message was not sent.";
      case "DM_PEER_NOT_ALLOWED":
        return "You can only message your direct reporting manager or team members.";
    }
    if (err.status === 429) return "Too many messages in a short time. Wait a moment, then tap Send.";
    if (err.status === 400) return "Message not sent. Check the text and try again.";
  }
  return "Message not sent. Tap Send to retry.";
}

/** User-facing copy for a failed thread / thread-list load. */
export function describeLoadError(err: unknown): string {
  if (err instanceof NetworkError) return "No internet connection. Messages need a connection — reconnect and tap Retry.";
  if (err instanceof ApiError && err.code === "DM_PEER_NOT_FOUND") return "This conversation is no longer available.";
  if (err instanceof ApiError && err.code === "DM_PEER_NOT_ALLOWED") return "You can only message your direct reporting manager or team members.";
  return "Couldn't load messages. Tap Retry.";
}

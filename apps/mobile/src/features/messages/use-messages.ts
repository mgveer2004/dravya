import type { DirectMessage, DirectMessageListResponse, DirectMessagePeer, DirectMessageThreadsResponse } from "@dravya/shared";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import * as Crypto from "expo-crypto";
import { useFocusEffect, useIsFocused } from "expo-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useIsOnline, useUserId } from "../../home/use-home-data";
import { endpoints } from "../../services/runtime";
import {
  afterSendFailure,
  clearThreadUnread,
  describeLoadError,
  describeSendError,
  hasUnreadIncomingMessages,
  markIncomingRead,
  MESSAGE_PAGE_SIZE,
  mergeMessages,
  messagesQueryKeys,
  onDraftChanged,
  prepareSend,
  THREAD_POLL_MS,
  type PendingSend,
} from "./messages-model";

/** The caller's DM counterparts (last message + unread counts), shared by the Messages tab, its badge and the chat header. */
export function useMessageThreads() {
  const userId = useUserId();
  return useQuery({
    queryKey: messagesQueryKeys.threads(userId),
    queryFn: ({ signal }) => endpoints.listMessageThreads(signal),
    enabled: userId !== null,
    staleTime: 15_000,
    retry: false,
  });
}

/** The thread list for the Messages tab: refreshed every time the tab gains focus. */
export function useMessageThreadsOnFocus() {
  const query = useMessageThreads();
  const { refetch } = query;
  useFocusEffect(
    useCallback(() => {
      void refetch({ cancelRefetch: false });
    }, [refetch]),
  );
  return query;
}

/** Unread direct messages for the Messages tab badge (separate from the system-alert bell count). */
export function useDmUnreadCount(): number {
  return useMessageThreads().data?.total_unread_count ?? 0;
}

type OlderPages = { items: DirectMessage[]; cursor: string | null };

/**
 * One conversation: the newest page polled every 6 s only while this screen is focused and online, older pages
 * appended on demand, and the thread marked read whenever an unread incoming message is on screen.
 */
export function useMessageThread(peerId: string) {
  const userId = useUserId();
  const queryClient = useQueryClient();
  const isFocused = useIsFocused();
  const isOnline = useIsOnline();
  const threads = useMessageThreads();

  const latest = useQuery({
    queryKey: messagesQueryKeys.thread(userId, peerId),
    queryFn: ({ signal }) => endpoints.getMessageThread(peerId, { limit: MESSAGE_PAGE_SIZE }, signal),
    enabled: userId !== null && peerId.length > 0,
    staleTime: 0,
    retry: false,
    refetchInterval: isFocused && isOnline === true ? THREAD_POLL_MS : false,
  });

  const [older, setOlder] = useState<OlderPages | null>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const loadingOlderRef = useRef(false);

  const latestItems = latest.data?.items;
  const items = useMemo(() => mergeMessages(older?.items ?? [], latestItems ?? []), [older, latestItems]);
  const nextCursor = older ? older.cursor : (latest.data?.next_cursor ?? null);

  const peer: DirectMessagePeer | null = latest.data?.peer ?? threads.data?.items.find((t) => t.peer.id === peerId)?.peer ?? null;

  /** Appends the next older page. Resolves to an error message, or null on success. */
  const loadOlder = useCallback(async (): Promise<string | null> => {
    if (nextCursor === null || loadingOlderRef.current) return null;
    loadingOlderRef.current = true;
    setLoadingOlder(true);
    try {
      const page = await endpoints.getMessageThread(peerId, { limit: MESSAGE_PAGE_SIZE, cursor: nextCursor });
      // The current live window is folded in so it stays visible even after newer messages push it out of the poll.
      setOlder((prev) => ({ items: mergeMessages(prev?.items ?? [], latestItems ?? [], page.items), cursor: page.next_cursor }));
      return null;
    } catch (err) {
      return describeLoadError(err);
    } finally {
      loadingOlderRef.current = false;
      setLoadingOlder(false);
    }
  }, [nextCursor, peerId, latestItems]);

  const markingRef = useRef(false);
  useEffect(() => {
    if (!isFocused || userId === null || markingRef.current) return;
    if (!hasUnreadIncomingMessages(items, userId)) return;
    markingRef.current = true;
    endpoints
      .markMessageThreadRead(peerId)
      .then(({ read_at }) => {
        queryClient.setQueryData<DirectMessageListResponse>(messagesQueryKeys.thread(userId, peerId), (prev) =>
          prev ? { ...prev, items: markIncomingRead(prev.items, userId, read_at) } : prev,
        );
        setOlder((prev) => (prev ? { ...prev, items: markIncomingRead(prev.items, userId, read_at) } : prev));
        queryClient.setQueryData<DirectMessageThreadsResponse>(messagesQueryKeys.threads(userId), (prev) => (prev ? clearThreadUnread(prev, peerId) : prev));
        void queryClient.invalidateQueries({ queryKey: messagesQueryKeys.threads(userId) });
      })
      .catch(() => {
        // Retried on the next poll that still shows an unread message; the badge simply stays until then.
      })
      .finally(() => {
        markingRef.current = false;
      });
  }, [isFocused, items, userId, peerId, queryClient]);

  return {
    peer,
    items,
    nextCursor,
    loadOlder,
    loadingOlder,
    isOnline,
    isLoading: latest.isLoading,
    hasData: latest.data !== undefined,
    error: latest.error ? describeLoadError(latest.error) : null,
    refetch: latest.refetch,
  };
}

/**
 * Online-only send. One press at a time; a failed attempt keeps its `client_uuid` so retrying the same text can never
 * store the message twice. The typed text is owned by the composer and is never cleared on failure.
 */
export function useSendDirectMessage(peerId: string) {
  const userId = useUserId();
  const queryClient = useQueryClient();
  const pendingRef = useRef<PendingSend>(null);
  const inFlightRef = useRef(false);
  const [isPending, setIsPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  /** Resolves to the body that was sent, or null when nothing was sent. */
  const send = useCallback(
    async (text: string): Promise<string | null> => {
      if (inFlightRef.current || userId === null || text.trim().length === 0) return null;
      inFlightRef.current = true;
      setIsPending(true);
      setError(null);
      const attempt = prepareSend(pendingRef.current, text, () => Crypto.randomUUID());
      pendingRef.current = attempt;
      try {
        const { message } = await endpoints.sendDirectMessage(peerId, { body: attempt.body, client_uuid: attempt.clientUuid });
        pendingRef.current = null;
        const threadKey = messagesQueryKeys.thread(userId, peerId);
        // A poll that started before the send would overwrite the cache without the new message.
        await queryClient.cancelQueries({ queryKey: threadKey });
        const hadThread = queryClient.getQueryData(threadKey) !== undefined;
        if (hadThread) {
          queryClient.setQueryData<DirectMessageListResponse>(threadKey, (prev) => (prev ? { ...prev, items: mergeMessages(prev.items, [message]) } : prev));
        } else {
          void queryClient.invalidateQueries({ queryKey: threadKey });
        }
        void queryClient.invalidateQueries({ queryKey: messagesQueryKeys.threads(userId) });
        return attempt.body;
      } catch (err) {
        pendingRef.current = afterSendFailure(attempt, err);
        setError(describeSendError(err));
        return null;
      } finally {
        inFlightRef.current = false;
        setIsPending(false);
      }
    },
    [peerId, queryClient, userId],
  );

  const onDraftChange = useCallback((text: string) => {
    pendingRef.current = onDraftChanged(pendingRef.current, text);
  }, []);

  const clearError = useCallback(() => setError(null), []);

  return { send, isPending, error, clearError, onDraftChange };
}

import Ionicons from "@expo/vector-icons/Ionicons";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useState } from "react";
import { ActivityIndicator, FlatList, Pressable, RefreshControl, StyleSheet, Text, View } from "react-native";
import { SafeAreaView, useSafeAreaInsets } from "react-native-safe-area-context";
import { ApiError, NetworkError } from "../api/errors";
import type { NotificationItem } from "../api/read-models";
import { notificationCategory } from "../home/notification-meta";
import { useNotificationsSnapshot, useUserId } from "../home/use-home-data";
import { useGuardedBack } from "../hooks/use-guarded-navigate";
import { endpoints } from "../services/runtime";
import { colors, radii, spacing, touchTarget, typography } from "../theme/tokens";
import { formatIstDateTime } from "../utils/ist-date";
import { Banner } from "./banner";
import { Button } from "./button";
import { Badge } from "./home-ui";
import { useToast } from "./toast";

const PAGE_SIZE = 50;

/** Alerts tab (MR and ASM): own notifications, unread first-class, pull-to-refresh, tap to mark read. */
export function NotificationsView({ showBack = false, title = "Alerts" }: { showBack?: boolean; title?: string } = {}) {
  const goBack = useGuardedBack("/");
  const insets = useSafeAreaInsets();
  const toast = useToast();
  const userId = useUserId();
  const queryClient = useQueryClient();
  const { loaded, isRefreshing, error, refetch } = useNotificationsSnapshot();

  const [older, setOlder] = useState<{ items: NotificationItem[]; cursor: string | null } | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [readIds, setReadIds] = useState<ReadonlySet<string>>(new Set());
  const [markingId, setMarkingId] = useState<string | null>(null);

  const firstPage = loaded?.data.items ?? [];
  const cursor = older ? older.cursor : (loaded?.data.next_cursor ?? null);
  const items = older ? [...firstPage, ...older.items] : firstPage;
  // Items marked read locally whose refreshed snapshot has not caught up yet.
  const locallyRead = items.filter((item) => item.read_at === null && readIds.has(item.id)).length;
  const unreadTotal = Math.max(0, (loaded?.data.unread_count ?? 0) - locallyRead);

  const onRefresh = useCallback(async () => {
    setOlder(null);
    setReadIds(new Set());
    await refetch();
  }, [refetch]);

  const loadMore = async () => {
    if (!cursor || loadingMore) return;
    setLoadingMore(true);
    try {
      const page = await endpoints.getNotifications({ limit: PAGE_SIZE, cursor });
      setOlder((prev) => ({ items: [...(prev?.items ?? []), ...page.items], cursor: page.next_cursor }));
    } catch (err) {
      toast.show(err instanceof NetworkError ? "No connection. Older alerts need internet." : "Couldn't load older alerts.", "warning");
    } finally {
      setLoadingMore(false);
    }
  };

  const markRead = async (item: NotificationItem) => {
    if (item.read_at !== null || readIds.has(item.id) || markingId) return;
    setMarkingId(item.id);
    try {
      await endpoints.markNotificationRead(item.id);
      setReadIds((prev) => new Set(prev).add(item.id));
      // The bell badge and the Home tab read the same query; refresh it in the background.
      void queryClient.invalidateQueries({ queryKey: ["notifications", userId] });
    } catch (err) {
      toast.show(
        err instanceof NetworkError ? "No connection. Reconnect to mark this alert as read." : err instanceof ApiError ? "Couldn't mark as read." : "Something went wrong.",
        "warning",
      );
    } finally {
      setMarkingId(null);
    }
  };

  return (
    <SafeAreaView style={styles.safe} edges={["top", "left", "right"]}>
      <View style={styles.titleBar}>
        {showBack ? (
          <Pressable accessibilityRole="button" accessibilityLabel="Back" onPress={goBack} style={styles.backButton}>
            <Ionicons name="arrow-back" size={26} color={colors.brand} />
          </Pressable>
        ) : null}
        <Text style={styles.title} accessibilityRole="header">
          {title}
        </Text>
        {unreadTotal > 0 ? <Badge label={`${unreadTotal} unread`} tone="danger" /> : null}
      </View>

      <FlatList
        data={items}
        keyExtractor={(item) => item.id}
        contentContainerStyle={[styles.list, { paddingBottom: spacing.md + insets.bottom }]}
        refreshControl={<RefreshControl refreshing={isRefreshing && loaded !== null} onRefresh={() => void onRefresh()} colors={[colors.brand]} tintColor={colors.brand} />}
        ListHeaderComponent={
          <View style={styles.listHeader}>
            {loaded?.fromCache ? <Banner tone="info" message={`Offline. Showing alerts saved earlier${loaded.fetchedAt ? ` (${formatIstDateTime(loaded.fetchedAt)})` : ""}.`} /> : null}
            {error && !loaded ? <Banner tone="warning" title="Couldn't load alerts" message="Pull down to try again. Alerts need a connection the first time." /> : null}
          </View>
        }
        renderItem={({ item }) => <NotificationRow item={item} read={item.read_at !== null || readIds.has(item.id)} busy={markingId === item.id} onPress={() => void markRead(item)} />}
        ListEmptyComponent={
          isRefreshing && !loaded ? (
            <ActivityIndicator style={styles.spinner} color={colors.brand} size="large" />
          ) : error && !loaded ? undefined : (
            <View style={styles.empty}>
              <Ionicons name="notifications-off-outline" size={44} color={colors.textMuted} />
              <Text style={styles.emptyTitle}>You&apos;re all caught up</Text>
              <Text style={styles.emptyBody}>New alerts about approvals, joint visits and your submissions will appear here.</Text>
            </View>
          )
        }
        ListFooterComponent={cursor ? <Button label="Load older alerts" variant="secondary" loading={loadingMore} onPress={() => void loadMore()} /> : undefined}
      />
    </SafeAreaView>
  );
}

function NotificationRow({ item, read, busy, onPress }: { item: NotificationItem; read: boolean; busy: boolean; onPress: () => void }) {
  const category = notificationCategory(item.type);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${read ? "" : "Unread. "}${category.label}. ${item.title}. ${item.body}`}
      accessibilityHint={read ? undefined : "Marks this alert as read"}
      onPress={onPress}
      style={({ pressed }) => [styles.row, !read && styles.rowUnread, pressed && styles.rowPressed]}
    >
      <View style={styles.rowTop}>
        <Badge label={category.label} tone={category.tone} />
        <View style={styles.rowTopRight}>
          <Text style={styles.time}>{formatIstDateTime(item.created_at)}</Text>
          {busy ? <ActivityIndicator size="small" color={colors.brand} /> : !read ? <View style={styles.dot} /> : null}
        </View>
      </View>
      <Text style={[styles.rowTitle, !read && styles.rowTitleUnread]}>{item.title}</Text>
      <Text style={styles.rowBody} numberOfLines={4}>
        {item.body}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  backButton: { width: touchTarget.min, height: touchTarget.min, alignItems: "center", justifyContent: "center", marginLeft: -spacing.xs },
  safe: { flex: 1, backgroundColor: colors.background },
  titleBar: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: spacing.md, paddingVertical: spacing.sm, minHeight: touchTarget.min },
  title: { ...typography.display, color: colors.text, flex: 1 },
  list: { padding: spacing.md, gap: spacing.sm, flexGrow: 1 },
  listHeader: { gap: spacing.sm },
  spinner: { marginTop: spacing.xl },
  row: { backgroundColor: colors.surface, borderRadius: radii.lg, borderWidth: 1, borderColor: colors.border, padding: spacing.md, gap: spacing.xs, minHeight: touchTarget.comfortable },
  rowUnread: { backgroundColor: colors.surfaceTint, borderColor: colors.goldBorder },
  rowPressed: { opacity: 0.85 },
  rowTop: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: spacing.xs },
  rowTopRight: { flexDirection: "row", alignItems: "center", gap: spacing.xs },
  time: { ...typography.caption, color: colors.textMuted },
  dot: { width: 8, height: 8, borderRadius: 4, backgroundColor: colors.status.error.fg },
  rowTitle: { ...typography.bodyStrong, color: colors.text },
  rowTitleUnread: { fontWeight: "700" },
  rowBody: { ...typography.body, color: colors.textSecondary },
  empty: { alignItems: "center", gap: spacing.xs, paddingVertical: spacing.xxl },
  emptyTitle: { ...typography.heading, color: colors.text },
  emptyBody: { ...typography.body, color: colors.textMuted, textAlign: "center", maxWidth: 320 },
});

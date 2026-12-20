import type { Href } from "expo-router";
import { useState } from "react";
import { FlatList, RefreshControl, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { SafeAreaView, useSafeAreaInsets } from "react-native-safe-area-context";
import { AmbientScreenBackdrop } from "../../components/ambient-screen-backdrop";
import { Banner } from "../../components/banner";
import { useUserId } from "../../home/use-home-data";
import { useGuardedNavigate } from "../../hooks/use-guarded-navigate";
import { colors, fontScale, getScreenPadding, spacing, touchTarget, typography } from "../../theme/tokens";
import { ActivityStateCard } from "../activity-logs/components/activity-state-card";
import { MessagesWatermark } from "./components/messages-watermark";
import { ThreadCard } from "./components/thread-card";
import { describeLoadError, MESSAGES_ROLE_CONFIG, messageThreadHref, type MessagesRole } from "./messages-model";
import { messagesPalette } from "./messages-palette";
import { useMessageThreadsOnFocus } from "./use-messages";

/** Keeps the last card clear of the tab bar. */
const BOTTOM_CLEARANCE = 96;
/** The logo watermark only fills the empty space below a short thread list. */
const WATERMARK_MAX_THREADS = 2;

type MessagesListScreenProps = {
  role?: MessagesRole;
  /** Chat routes are `${threadBasePath}/${peerId}`. */
  threadBasePath?: string;
};

/** Messages tab: the caller's direct conversations (an MR's ASM, or an ASM's MRs). Online-only; refreshed on every focus. */
export function MessagesListScreen({ role = "MR", threadBasePath = MESSAGES_ROLE_CONFIG[role].threadBasePath }: MessagesListScreenProps = {}) {
  const open = useGuardedNavigate();
  const userId = useUserId();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const gutter = getScreenPadding(width);
  const threads = useMessageThreadsOnFocus();
  const [refreshing, setRefreshing] = useState(false);
  const copy = MESSAGES_ROLE_CONFIG[role];
  const items = threads.data?.items ?? [];
  const showWatermark = items.length <= WATERMARK_MAX_THREADS;

  const onRefresh = async () => {
    setRefreshing(true);
    try {
      await threads.refetch();
    } finally {
      setRefreshing(false);
    }
  };

  const emptyState = threads.isLoading ? (
    <ActivityStateCard kind="loading" message="Loading your messages…" />
  ) : threads.error && !threads.data ? (
    <ActivityStateCard kind="error" message={describeLoadError(threads.error)} onRetry={() => void threads.refetch()} />
  ) : (
    <ActivityStateCard kind="empty" title={copy.emptyTitle} message={copy.emptyMessage} />
  );

  return (
    <AmbientScreenBackdrop style={styles.canvas}>
      <SafeAreaView style={styles.flex} edges={["top", "left", "right"]}>
        <View style={[styles.top, { paddingHorizontal: gutter }]}>
          <Text style={styles.title} numberOfLines={1} maxFontSizeMultiplier={fontScale.header} accessibilityRole="header">
            Messages
          </Text>
          <Text style={styles.subtitle} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
            {copy.listSubtitle}
          </Text>
        </View>
        <FlatList
          style={styles.flex}
          data={items}
          keyExtractor={(thread) => thread.peer.id}
          renderItem={({ item }) => <ThreadCard thread={item} myUserId={userId} onPress={() => open(messageThreadHref(threadBasePath, item.peer.id) as Href)} />}
          ItemSeparatorComponent={Separator}
          ListHeaderComponent={
            threads.error && threads.data ? <Banner tone="warning" message="Couldn't refresh. Showing the last loaded conversations." /> : undefined
          }
          ListHeaderComponentStyle={styles.header}
          ListEmptyComponent={emptyState}
          ListFooterComponent={showWatermark ? MessagesWatermark : undefined}
          ListFooterComponentStyle={showWatermark ? styles.footer : undefined}
          contentContainerStyle={[styles.content, { paddingHorizontal: gutter, paddingBottom: insets.bottom + BOTTOM_CLEARANCE }]}
          showsVerticalScrollIndicator={false}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void onRefresh()} tintColor={colors.goldText} colors={[colors.goldText]} />}
        />
      </SafeAreaView>
    </AmbientScreenBackdrop>
  );
}

const Separator = () => <View style={styles.separator} />;

const styles = StyleSheet.create({
  flex: { flex: 1 },
  canvas: { backgroundColor: messagesPalette.canvas },
  top: { paddingTop: spacing.xs, paddingBottom: spacing.xs, minHeight: touchTarget.min, justifyContent: "center" },
  title: { ...typography.display, color: colors.text },
  subtitle: { ...typography.body, color: colors.textSecondary },
  content: { paddingTop: spacing.xs, flexGrow: 1 },
  header: { paddingBottom: spacing.sm },
  footer: { flexGrow: 1 },
  separator: { height: spacing.sm },
});

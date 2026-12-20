import type { DirectMessage } from "@dravya/shared";
import Ionicons from "@expo/vector-icons/Ionicons";
import type { Href } from "expo-router";
import { useCallback, useState, type ReactNode } from "react";
import { FlatList, KeyboardAvoidingView, Platform, StyleSheet, Text, View } from "react-native";
import { SafeAreaView, useSafeAreaInsets } from "react-native-safe-area-context";
import { Banner } from "../../components/banner";
import { Button } from "../../components/button";
import { PressableScale } from "../../components/pressable-scale";
import { useToast } from "../../components/toast";
import { useUserId } from "../../home/use-home-data";
import { useGuardedBack } from "../../hooks/use-guarded-navigate";
import { colors, fontScale, radii, spacing, touchTarget, typography } from "../../theme/tokens";
import { ActivityStateCard } from "../activity-logs/components/activity-state-card";
import { ChatComposer } from "./components/chat-composer";
import { MessageBubble } from "./components/message-bubble";
import { PeerAvatar } from "./components/peer-avatar";
import { chatEmptyText, composerPlaceholder, MESSAGES_ROLE_CONFIG, type MessagesRole } from "./messages-model";
import { messagesPalette } from "./messages-palette";
import { useMessageThread, useSendDirectMessage } from "./use-messages";

type ChatScreenProps = {
  peerId: string;
  role?: MessagesRole;
  /** Where Back goes when the chat was opened without a screen beneath it (e.g. a deep link). */
  backFallback?: string;
};

/** 1-on-1 conversation (MR ↔ their ASM): newest at the bottom (inverted list), composer pinned above the keyboard. */
export function ChatScreen({ peerId, role = "MR", backFallback = MESSAGES_ROLE_CONFIG[role].chatBackFallback }: ChatScreenProps) {
  const userId = useUserId();
  const toast = useToast();
  const insets = useSafeAreaInsets();
  const goBack = useGuardedBack(backFallback as Href);
  const thread = useMessageThread(peerId);
  const sender = useSendDirectMessage(peerId);
  const [draft, setDraft] = useState("");
  const copy = MESSAGES_ROLE_CONFIG[role];

  const peerName = thread.peer?.full_name ?? copy.peerFallbackName;
  const peerRole = thread.peer?.role ?? copy.peerFallbackRole;

  const onChangeDraft = (text: string) => {
    setDraft(text);
    sender.onDraftChange(text);
  };

  const onSend = async () => {
    const sent = await sender.send(draft);
    // Only clear what was sent; anything typed while the request was in flight stays.
    if (sent !== null) setDraft((current) => (current.trim() === sent ? "" : current));
  };

  const onLoadOlder = async () => {
    const error = await thread.loadOlder();
    if (error) toast.show(error, "warning");
  };

  const renderItem = useCallback(
    ({ item }: { item: DirectMessage }) => <MessageBubble message={item} mine={item.sender_id === userId} peerName={peerName} />,
    [userId, peerName],
  );

  let body: ReactNode;
  if (thread.items.length > 0) {
    body = (
      <FlatList
        inverted
        style={styles.flex}
        data={thread.items}
        keyExtractor={(m) => m.id}
        renderItem={renderItem}
        contentContainerStyle={styles.list}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode={Platform.OS === "ios" ? "interactive" : "on-drag"}
        ListFooterComponent={
          thread.nextCursor !== null ? (
            <Button label="Load older messages" variant="link" loading={thread.loadingOlder} onPress={() => void onLoadOlder()} containerStyle={styles.older} />
          ) : undefined
        }
      />
    );
  } else if (thread.isLoading) {
    body = (
      <View style={styles.center}>
        <ActivityStateCard kind="loading" message="Loading conversation…" />
      </View>
    );
  } else if (thread.error && !thread.hasData) {
    body = (
      <View style={styles.center}>
        <ActivityStateCard kind="error" message={thread.error} onRetry={() => void thread.refetch()} />
      </View>
    );
  } else {
    body = (
      <View style={styles.center}>
        <View style={styles.empty}>
          <PeerAvatar name={peerName} size={56} />
          <Text style={styles.emptyText}>{chatEmptyText(role, thread.peer?.full_name)}</Text>
        </View>
      </View>
    );
  }

  return (
    <SafeAreaView style={styles.safe} edges={["top", "left", "right"]}>
      <View style={styles.header}>
        <PressableScale accessibilityLabel="Back" onPress={goBack} containerStyle={styles.back} style={styles.backInner}>
          <Ionicons name="arrow-back" size={24} color={colors.text} />
        </PressableScale>
        <PeerAvatar name={peerName} size={38} />
        <View style={styles.headerText}>
          <Text style={styles.name} numberOfLines={1} maxFontSizeMultiplier={fontScale.header} accessibilityRole="header">
            {peerName}
          </Text>
          <View style={styles.rolePill}>
            <Text style={styles.roleText} maxFontSizeMultiplier={fontScale.header}>
              {peerRole}
            </Text>
          </View>
        </View>
      </View>

      <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === "ios" ? "padding" : "height"}>
        {thread.isOnline === false ? (
          <View style={styles.offline}>
            <Banner tone="info" message="You're offline. Messages send and refresh once you reconnect." />
          </View>
        ) : null}
        {body}
        <ChatComposer
          value={draft}
          onChangeText={onChangeDraft}
          onSend={() => void onSend()}
          sending={sender.isPending}
          error={sender.error}
          onDismissError={sender.clearError}
          bottomInset={insets.bottom}
          placeholder={composerPlaceholder(role, thread.peer?.full_name)}
        />
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: messagesPalette.canvas },
  flex: { flex: 1 },
  header: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.xs,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs,
    minHeight: touchTarget.comfortable,
    backgroundColor: messagesPalette.headerSurface,
    borderBottomWidth: 1,
    borderBottomColor: messagesPalette.headerHairline,
  },
  back: { marginLeft: -spacing.xs },
  backInner: { width: touchTarget.min, height: touchTarget.min, alignItems: "center", justifyContent: "center" },
  headerText: { flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: spacing.xs },
  name: { ...typography.heading, color: colors.text, flexShrink: 1 },
  rolePill: { paddingHorizontal: 6, paddingVertical: 1, borderRadius: radii.pill, backgroundColor: colors.surfaceTint, borderWidth: 1, borderColor: colors.goldBorder },
  roleText: { ...typography.micro, color: colors.goldText },
  offline: { paddingHorizontal: spacing.md, paddingTop: spacing.xs },
  list: { paddingHorizontal: spacing.md, paddingVertical: spacing.sm },
  older: { marginBottom: spacing.xs },
  center: { flex: 1, justifyContent: "center", padding: spacing.md },
  empty: { alignItems: "center", gap: spacing.sm, paddingHorizontal: spacing.lg },
  emptyText: { ...typography.body, color: colors.textSecondary, textAlign: "center", maxWidth: 300 },
});

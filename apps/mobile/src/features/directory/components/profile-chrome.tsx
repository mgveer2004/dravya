import Ionicons from "@expo/vector-icons/Ionicons";
import { useRouter, type Href } from "expo-router";
import type { ReactNode } from "react";
import { ActivityIndicator, ScrollView, StyleSheet, Text, View, useWindowDimensions } from "react-native";
import { SafeAreaView, useSafeAreaInsets } from "react-native-safe-area-context";
import { AmbientScreenBackdrop } from "../../../components/ambient-screen-backdrop";
import { Button } from "../../../components/button";
import { PressableScale } from "../../../components/pressable-scale";
import { useSinglePress } from "../../../hooks/use-single-press";
import { colors, fontScale, getScreenPadding, radii, shadows, spacing, touchTarget, typography } from "../../../theme/tokens";
import { backGate } from "../../../utils/press-gate";
import type { StatusPillView } from "../profile-view";

const MR_DIRECTORY: Href = "/(mr)/directory";

/** Back arrow that returns to wherever the profile was opened from (Directory, map, or another profile). */
function useBack(fallback: Href): () => void {
  const router = useRouter();
  return useSinglePress(() => (router.canGoBack() ? router.back() : router.replace(fallback)), backGate);
}

function StatusPill({ pill }: { pill: StatusPillView }) {
  const tone = pill.active ? colors.status.success : colors.status.warning;
  return (
    <View style={[styles.pill, { backgroundColor: tone.bg, borderColor: tone.border }]} accessible accessibilityLabel={`Status: ${pill.label}`}>
      <View style={[styles.pillDot, { backgroundColor: pill.active ? tone.fg : colors.pendingAmber }]} />
      <Text style={[styles.pillText, { color: tone.fg }]} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
        {pill.label}
      </Text>
    </View>
  );
}

type ScaffoldProps = {
  eyebrow: string;
  status?: StatusPillView;
  /** Where Back lands when there is no screen beneath the profile. */
  backFallback?: Href;
  children: ReactNode;
};

/**
 * Full-page profile frame on the shared champagne backdrop: a quiet top bar (back, `Doctor Profile` eyebrow, status
 * pill) above a scrolling body. The entity name lives only in the hero card, never twice.
 */
export function ProfileScaffold({ eyebrow, status, backFallback = MR_DIRECTORY, children }: ScaffoldProps) {
  const back = useBack(backFallback);
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const gutter = getScreenPadding(width);

  return (
    <AmbientScreenBackdrop>
      <SafeAreaView style={styles.flex} edges={["top", "left", "right"]}>
        <View style={[styles.topBar, { paddingHorizontal: gutter }]}>
          <PressableScale accessibilityRole="button" accessibilityLabel="Back" onPress={back} containerStyle={styles.back} style={styles.backInner}>
            <Ionicons name="arrow-back" size={24} color={colors.text} />
          </PressableScale>
          <Text style={styles.eyebrow} numberOfLines={1} maxFontSizeMultiplier={fontScale.header} accessibilityRole="header">
            {eyebrow}
          </Text>
          {status ? <StatusPill pill={status} /> : null}
        </View>
        <ScrollView
          contentContainerStyle={[styles.content, { paddingHorizontal: gutter, paddingBottom: insets.bottom + spacing.xl }]}
          showsVerticalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
        >
          {children}
        </ScrollView>
      </SafeAreaView>
    </AmbientScreenBackdrop>
  );
}

/** Loading / not-found body shown inside the same frame, so the back arrow always works. */
export function ProfileMessage({
  eyebrow,
  loading,
  message,
  backFallback = MR_DIRECTORY,
}: {
  eyebrow: string;
  loading: boolean;
  message?: string;
  backFallback?: Href;
}) {
  const back = useBack(backFallback);
  return (
    <ProfileScaffold eyebrow={eyebrow} backFallback={backFallback}>
      <View style={styles.center}>
        {loading ? <ActivityIndicator color={colors.goldText} /> : null}
        <Text style={styles.centerText}>{loading ? "Loading profile…" : message}</Text>
        {!loading ? <Button label="Back to Directory" variant="secondary" onPress={back} /> : null}
      </View>
    </ProfileScaffold>
  );
}

/** White card with an optional quiet section title (`Practice Details`, `Linked Chemists`, ...) and a trailing action. */
export function ProfileCard({ title, right, children }: { title?: string; right?: ReactNode; children: ReactNode }) {
  return (
    <View style={styles.card}>
      {title ? (
        <View style={styles.cardHeader}>
          <Text style={styles.cardTitle} numberOfLines={1} maxFontSizeMultiplier={fontScale.header} accessibilityRole="header">
            {title}
          </Text>
          {right}
        </View>
      ) : null}
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  topBar: { flexDirection: "row", alignItems: "center", gap: spacing.xs, minHeight: touchTarget.min + spacing.xs, paddingTop: spacing.xxs },
  back: { marginLeft: -spacing.xs },
  backInner: { width: touchTarget.min, height: touchTarget.min, alignItems: "center", justifyContent: "center" },
  eyebrow: { flex: 1, ...typography.eyebrow, color: colors.goldText },
  pill: { flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 1, paddingHorizontal: 10, paddingVertical: 5, borderRadius: radii.pill, borderWidth: 1 },
  pillDot: { width: 6, height: 6, borderRadius: 3 },
  pillText: { ...typography.micro, flexShrink: 1 },
  content: { paddingTop: spacing.xs, gap: spacing.sm },
  center: { alignItems: "center", gap: spacing.sm, paddingVertical: spacing.xl },
  centerText: { ...typography.body, color: colors.textSecondary, textAlign: "center" },
  card: {
    gap: spacing.sm,
    padding: spacing.md,
    borderRadius: radii.lg,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
    ...shadows.card,
  },
  cardHeader: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: spacing.xs, minHeight: 28 },
  cardTitle: { flexShrink: 1, ...typography.heading, fontSize: 15, color: colors.text },
});

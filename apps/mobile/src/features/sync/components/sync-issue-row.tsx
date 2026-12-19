import Ionicons from "@expo/vector-icons/Ionicons";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { Button } from "../../../components/button";
import { colors, fontScale, radii, spacing, touchTarget, typography } from "../../../theme/tokens";
import type { SyncIssueItem } from "../sync-issues-model";

type SyncIssueRowProps = {
  item: SyncIssueItem;
  expanded: boolean;
  onToggle: () => void;
  /** This row's Retry is running. */
  retrying: boolean;
  /** Another sync or retry is running. */
  disabled: boolean;
  onRetry: () => void;
};

/** One field record: title, doctor / chemist, one-line status; tap to reveal the full reason, times and Retry. */
export function SyncIssueRow({ item, expanded, onToggle, retrying, disabled, onRetry }: SyncIssueRowProps) {
  const tone = colors.status[item.status.tone];
  return (
    <View style={[styles.card, { borderColor: item.status.tone === "info" ? colors.border : tone.border }]}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded }}
        accessibilityLabel={`${item.title}${item.subtitle ? `, ${item.subtitle}` : ""}. ${item.status.label}. ${item.headline}`}
        accessibilityHint={expanded ? "Hides the details" : "Shows the details"}
        onPress={onToggle}
        style={styles.header}
      >
        <View style={[styles.dot, { backgroundColor: tone.fg }]} />
        <View style={styles.text}>
          <Text style={styles.title} maxFontSizeMultiplier={fontScale.header}>
            {item.title}
          </Text>
          {item.subtitle ? (
            <Text style={styles.subtitle} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
              {item.subtitle}
            </Text>
          ) : null}
          <Text style={styles.headline} maxFontSizeMultiplier={fontScale.header}>
            {item.headline}
          </Text>
        </View>
        <View style={styles.side}>
          <View style={[styles.pill, { backgroundColor: tone.bg, borderColor: tone.border }]}>
            <Text style={[styles.pillText, { color: tone.fg }]} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
              {item.status.label}
            </Text>
          </View>
          <Ionicons name={expanded ? "chevron-up" : "chevron-down"} size={18} color={colors.textMuted} />
        </View>
      </Pressable>

      {expanded ? (
        <View style={styles.details}>
          <Text style={styles.detail}>{item.detail}</Text>
          <DetailLine icon="time-outline" text={`Saved ${item.createdText}`} />
          <DetailLine icon="repeat-outline" text={item.attemptsText} />
          {item.nextRetryText ? <DetailLine icon="hourglass-outline" text={item.nextRetryText} /> : null}
          {item.reference ? <DetailLine icon="pricetag-outline" text={`Reference for your ASM: ${item.reference}`} /> : null}
          {item.canRetry ? (
            <Button label="Retry" variant="secondary" dense leadingIcon="refresh-outline" loading={retrying} disabled={disabled} onPress={onRetry} />
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

function DetailLine({ icon, text }: { icon: keyof typeof Ionicons.glyphMap; text: string }) {
  return (
    <View style={styles.line}>
      <Ionicons name={icon} size={14} color={colors.textMuted} />
      <Text style={styles.lineText}>{text}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { borderRadius: radii.md, borderWidth: 1, backgroundColor: colors.surface },
  header: { flexDirection: "row", alignItems: "flex-start", gap: spacing.xs, minHeight: touchTarget.min, padding: spacing.sm },
  dot: { width: 8, height: 8, borderRadius: radii.pill, marginTop: 6 },
  text: { flex: 1, minWidth: 0, gap: 2 },
  title: { ...typography.bodyStrong, color: colors.text },
  subtitle: { ...typography.caption, color: colors.textSecondary },
  headline: { ...typography.caption, color: colors.textSecondary },
  side: { alignItems: "flex-end", gap: spacing.xxs, flexShrink: 0 },
  pill: { height: 24, paddingHorizontal: spacing.xs, justifyContent: "center", borderRadius: radii.pill, borderWidth: 1 },
  pillText: { ...typography.micro },
  details: { gap: spacing.xs, paddingHorizontal: spacing.sm, paddingBottom: spacing.sm, borderTopWidth: 1, borderTopColor: colors.border, paddingTop: spacing.sm },
  detail: { ...typography.body, color: colors.text },
  line: { flexDirection: "row", alignItems: "center", gap: spacing.xxs },
  lineText: { ...typography.caption, color: colors.textSecondary, flexShrink: 1, minWidth: 0 },
});

import { PRIVATE_NOTE_MAX_LENGTH } from "@dravya/shared";
import Ionicons from "@expo/vector-icons/Ionicons";
import type { ReactNode } from "react";
import { Pressable, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { TextField } from "../../../components/text-field";
import { colors, fontScale, getScreenPadding, radii, spacing, tabularNums, touchTarget, typography } from "../../../theme/tokens";

export const VISIT_CANVAS = "#F4F6F4";
export const VISIT_CARD_BORDER = "#E5EAE7";
export const VISIT_DIVIDER = "#EDF1EE";
export const VISIT_SELECTED_BG = "#EEF7F2";
export const VISIT_INSET_BG = "#F0F8F4";
export const VISIT_MUTED_SLATE = "#64748B";

export type VisitSheetChrome = {
  subtitle: string | null;
  /** 0..1 fill for the slim emerald progress bar directly under the header; null hides the bar. */
  progress: number | null;
  /** Custom back handler (e.g. Doctor Step 2 -> Step 1). When null, header back returns to the stop list. */
  onBack: (() => void) | null;
};

export function FieldError({ message }: { message: string }) {
  return (
    <Text style={styles.error} accessibilityLiveRegion="polite">
      {message}
    </Text>
  );
}

export function SectionLabel({ children }: { children: string }) {
  return (
    <Text style={styles.section} maxFontSizeMultiplier={fontScale.header}>
      {children}
    </Text>
  );
}

export function SectionCard({
  title,
  headerRight,
  children,
}: {
  title?: string;
  headerRight?: ReactNode;
  children: ReactNode;
}) {
  return (
    <View style={styles.sectionCard}>
      {title || headerRight ? (
        <View style={styles.sectionCardHeader}>
          {title ? (
            <Text style={styles.sectionCardTitle} maxFontSizeMultiplier={fontScale.header}>
              {title}
            </Text>
          ) : (
            <View style={styles.flex} />
          )}
          {headerRight}
        </View>
      ) : null}
      {children}
    </View>
  );
}

export function CardDivider() {
  return <View style={styles.divider} />;
}

export function StickyFooter({ children }: { children: ReactNode }) {
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  return (
    <View
      style={[
        styles.stickyFooter,
        {
          paddingHorizontal: getScreenPadding(width),
          paddingBottom: Math.max(insets.bottom, spacing.sm) + spacing.xxs,
        },
      ]}
    >
      {children}
    </View>
  );
}

export function TrustHeader({
  icon,
  name,
  detail,
  pill,
  verified,
}: {
  icon: keyof typeof Ionicons.glyphMap;
  name: string;
  detail: string | null;
  pill: string | null;
  verified: string;
}) {
  return (
    <View style={styles.trustCard}>
      <View style={styles.trustRow}>
        <View style={styles.trustIconCircle}>
          <Ionicons name={icon} size={18} color={colors.field.primary} />
        </View>
        <View style={styles.trustText}>
          <View style={styles.trustTitleRow}>
            <Text style={styles.trustName} numberOfLines={2} maxFontSizeMultiplier={fontScale.header}>
              {name}
            </Text>
            {pill ? (
              <View style={styles.pill}>
                <Text style={styles.pillText} maxFontSizeMultiplier={fontScale.header}>
                  {pill}
                </Text>
              </View>
            ) : null}
          </View>
          {detail ? (
            <Text style={styles.trustDetail} numberOfLines={2}>
              {detail}
            </Text>
          ) : null}
        </View>
      </View>
      <View style={styles.verified}>
        <Text style={styles.verifiedText}>{verified}</Text>
      </View>
    </View>
  );
}

type ChipLayout = "wrap" | "row" | "grid2";

export function ChoiceChips<T extends string>({
  label,
  options,
  value,
  onChange,
  allowClear = false,
  layout = "wrap",
  error,
  helper,
}: {
  label: string;
  options: readonly { value: T; label: string }[];
  value: T | null;
  onChange: (value: T | null) => void;
  allowClear?: boolean;
  layout?: ChipLayout;
  error?: string | null;
  helper?: string;
}) {
  const renderChip = (option: { value: T; label: string }, mode: ChipLayout) => {
    const selected = option.value === value;
    const isRow = mode === "row";
    const isGrid = mode === "grid2";
    return (
      <Pressable
        key={option.value}
        accessibilityRole="radio"
        accessibilityState={{ selected }}
        accessibilityLabel={option.label}
        onPress={() => onChange(selected && allowClear ? null : option.value)}
        style={({ pressed }) => [
          styles.chip,
          isRow && styles.chipRow,
          isGrid && styles.chipGrid,
          selected && styles.chipOn,
          error ? styles.chipError : null,
          pressed && styles.pressed,
        ]}
      >
        <Text
          style={[styles.chipText, isRow && styles.chipTextCompact, selected && styles.chipTextOn]}
          maxFontSizeMultiplier={fontScale.header}
          numberOfLines={isRow ? 1 : undefined}
          adjustsFontSizeToFit={isRow}
          minimumFontScale={isRow ? 0.82 : undefined}
        >
          {option.label}
        </Text>
      </Pressable>
    );
  };

  const renderOptions = () => {
    if (layout === "row") {
      return (
        <View style={styles.rowContainer} accessibilityRole="radiogroup" accessibilityLabel={label || undefined}>
          {options.map((option) => renderChip(option, "row"))}
        </View>
      );
    }
    if (layout === "grid2") {
      const pairs: (readonly { value: T; label: string }[])[] = [];
      for (let i = 0; i < options.length; i += 2) {
        pairs.push(options.slice(i, i + 2));
      }
      return (
        <View style={styles.gridContainer} accessibilityRole="radiogroup" accessibilityLabel={label || undefined}>
          {pairs.map((pair, rowIndex) => (
            <View key={rowIndex} style={styles.gridRow}>
              {pair.map((option) => renderChip(option, "grid2"))}
              {pair.length === 1 ? <View style={styles.flex} /> : null}
            </View>
          ))}
        </View>
      );
    }
    return (
      <View style={styles.wrap} accessibilityRole="radiogroup" accessibilityLabel={label || undefined}>
        {options.map((option) => renderChip(option, "wrap"))}
      </View>
    );
  };

  return (
    <View style={styles.field}>
      {label ? (
        <Text style={styles.label} maxFontSizeMultiplier={fontScale.header}>
          {label}
        </Text>
      ) : null}
      {renderOptions()}
      {helper && !error ? <Text style={styles.helper}>{helper}</Text> : null}
      {error ? <FieldError message={error} /> : null}
    </View>
  );
}

/**
 * Grouped radio list for Evidence Ladder 0–4: crisp number pill badge (`0`..`4`) on the left,
 * description cleanly aligned on the right, subtle emerald highlight on the active row.
 */
export function EvidenceLadderList({
  label,
  options,
  value,
  onChange,
  error,
}: {
  label: string;
  options: readonly { value: number; label: string }[];
  value: number | null;
  onChange: (value: number) => void;
  error?: string | null;
}) {
  return (
    <View style={styles.field}>
      <Text style={styles.label} maxFontSizeMultiplier={fontScale.header}>
        {label}
      </Text>
      <View
        accessibilityRole="radiogroup"
        accessibilityLabel={label}
        style={[styles.ladderGroup, error ? styles.ladderGroupError : null]}
      >
        {options.map((option, index) => {
          const selected = option.value === value;
          const description = option.label.replace(/^\d+\s*·\s*/, "");
          return (
            <Pressable
              key={option.value}
              accessibilityRole="radio"
              accessibilityState={{ selected }}
              accessibilityLabel={option.label}
              onPress={() => onChange(option.value)}
              style={({ pressed }) => [
                styles.ladderRow,
                index > 0 && styles.ladderRowBorder,
                selected && styles.ladderRowSelected,
                pressed && styles.pressed,
              ]}
            >
              <View style={[styles.ladderBadge, selected && styles.ladderBadgeSelected]}>
                <Text style={[styles.ladderBadgeText, selected && styles.ladderBadgeTextSelected]} maxFontSizeMultiplier={fontScale.header}>
                  {option.value}
                </Text>
              </View>
              <Text style={[styles.ladderDesc, selected && styles.ladderDescSelected]}>{description}</Text>
              <View style={[styles.radioOuter, selected && styles.radioOuterSelected]}>
                {selected ? <View style={styles.radioInner} /> : null}
              </View>
            </Pressable>
          );
        })}
      </View>
      {error ? <FieldError message={error} /> : null}
    </View>
  );
}

export function MultiChips({
  label,
  options,
  values,
  onChange,
  error,
  helper,
}: {
  label: string;
  options: readonly { value: string; label: string }[];
  values: readonly string[];
  onChange: (values: string[]) => void;
  error?: string | null;
  helper?: string;
}) {
  const selected = new Set(values);
  return (
    <View style={styles.field}>
      <Text style={styles.label} maxFontSizeMultiplier={fontScale.header}>
        {label}
      </Text>
      <View style={styles.wrap}>
        {options.map((option) => {
          const on = selected.has(option.value);
          return (
            <Pressable
              key={option.value}
              accessibilityRole="checkbox"
              accessibilityState={{ checked: on }}
              accessibilityLabel={option.label}
              onPress={() => onChange(on ? values.filter((id) => id !== option.value) : [...values, option.value])}
              style={({ pressed }) => [styles.chip, on && styles.chipOn, pressed && styles.pressed]}
            >
              <Text style={[styles.chipText, on && styles.chipTextOn]} maxFontSizeMultiplier={fontScale.header}>
                {option.label}
              </Text>
            </Pressable>
          );
        })}
      </View>
      {helper && !error ? <Text style={styles.helper}>{helper}</Text> : null}
      {error ? <FieldError message={error} /> : null}
    </View>
  );
}

export function YesNo({
  label,
  value,
  onChange,
  error,
}: {
  label: string;
  value: "NO" | "YES" | null;
  onChange: (value: "NO" | "YES") => void;
  error?: string | null;
}) {
  return (
    <ChoiceChips
      label={label}
      layout="grid2"
      options={[
        { value: "NO", label: "No" },
        { value: "YES", label: "Yes" },
      ]}
      value={value}
      onChange={(next) => {
        if (next) onChange(next);
      }}
      error={error}
    />
  );
}

export function NudgeCard({ messages }: { messages: readonly string[] }) {
  if (messages.length === 0) return null;
  return (
    <View style={styles.nudge} accessibilityRole="alert" accessibilityLiveRegion="polite">
      <Ionicons name="alert-circle-outline" size={20} color={colors.status.warning.fg} />
      <View style={styles.nudgeText}>
        <Text style={styles.nudgeTitle}>Quick double-check...</Text>
        {messages.map((message, index) => (
          <Text key={`${index}-${message.slice(0, 24)}`} style={styles.nudgeBody}>
            {message}
          </Text>
        ))}
      </View>
    </View>
  );
}

export function PrivateNoteField({ value, onChange, error }: { value: string; onChange: (value: string) => void; error?: string | null }) {
  return (
    <View style={styles.field}>
      <TextField
        label="Private note"
        value={value}
        onChangeText={(text) => onChange(text.slice(0, PRIVATE_NOTE_MAX_LENGTH))}
        maxLength={PRIVATE_NOTE_MAX_LENGTH}
        placeholder="Private note for your own memory — optional"
        returnKeyType="done"
        error={error}
      />
      <Text style={styles.counter}>
        {value.length}/{PRIVATE_NOTE_MAX_LENGTH}
      </Text>
    </View>
  );
}

export function FormLoading({ message }: { message: string }) {
  return (
    <View style={styles.loadingCard}>
      <Text style={styles.helper}>{message}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  sectionCard: {
    backgroundColor: colors.surface,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: VISIT_CARD_BORDER,
    padding: 14,
    gap: 12,
  },
  sectionCardHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: spacing.xs,
  },
  sectionCardTitle: {
    ...typography.cardTitle,
    color: colors.text,
    flex: 1,
    minWidth: 0,
  },
  divider: {
    height: 1,
    backgroundColor: VISIT_DIVIDER,
  },
  stickyFooter: {
    flexShrink: 0,
    backgroundColor: colors.surface,
    borderTopWidth: 1,
    borderTopColor: VISIT_CARD_BORDER,
    paddingTop: spacing.sm,
  },
  loadingCard: {
    backgroundColor: colors.surface,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: VISIT_CARD_BORDER,
    padding: spacing.md,
    alignItems: "center",
  },
  trustCard: {
    backgroundColor: colors.surface,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: VISIT_CARD_BORDER,
    padding: 14,
    gap: 10,
  },
  trustRow: { flexDirection: "row", alignItems: "flex-start", gap: 10 },
  trustIconCircle: {
    width: 36,
    height: 36,
    borderRadius: radii.pill,
    backgroundColor: VISIT_SELECTED_BG,
    borderWidth: 1,
    borderColor: colors.field.primaryTintBorder,
    alignItems: "center",
    justifyContent: "center",
  },
  trustText: { flex: 1, minWidth: 0, gap: 3 },
  trustTitleRow: { flexDirection: "row", alignItems: "flex-start", gap: spacing.xs, flexWrap: "wrap" },
  trustName: { ...typography.heading, color: colors.text, flexShrink: 1 },
  trustDetail: { ...typography.caption, color: VISIT_MUTED_SLATE },
  pill: {
    paddingHorizontal: 10,
    paddingVertical: 3,
    borderRadius: radii.pill,
    backgroundColor: VISIT_SELECTED_BG,
    borderWidth: 1,
    borderColor: colors.field.primaryTintBorder,
  },
  pillText: { ...typography.micro, color: colors.field.primary },
  verified: {
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: 10,
    backgroundColor: colors.status.success.bg,
    borderWidth: 1,
    borderColor: colors.status.success.border,
  },
  verifiedText: { ...typography.caption, ...tabularNums, color: colors.status.success.fg, fontWeight: "600" },
  field: { gap: spacing.xs },
  section: { ...typography.cardTitle, color: colors.text },
  label: { ...typography.label, color: colors.textSecondary },
  helper: { ...typography.caption, color: VISIT_MUTED_SLATE },
  error: { ...typography.caption, color: colors.status.error.fg },
  wrap: { flexDirection: "row", flexWrap: "wrap", gap: spacing.xs },
  rowContainer: { flexDirection: "row", gap: 6 },
  gridContainer: { gap: spacing.xs },
  gridRow: { flexDirection: "row", gap: spacing.xs },
  chip: {
    minHeight: touchTarget.min,
    maxWidth: "100%",
    paddingHorizontal: 12,
    paddingVertical: spacing.xs,
    borderRadius: radii.pill,
    borderWidth: 1,
    borderColor: colors.borderInput,
    backgroundColor: "#FAFBF9",
    alignItems: "center",
    justifyContent: "center",
    alignSelf: "flex-start",
  },
  chipRow: {
    flex: 1,
    minWidth: 0,
    paddingHorizontal: 4,
    borderRadius: 12,
    alignSelf: "stretch",
  },
  chipGrid: {
    flex: 1,
    minWidth: 0,
    paddingHorizontal: 10,
    borderRadius: 12,
    alignSelf: "stretch",
  },
  chipOn: { backgroundColor: VISIT_SELECTED_BG, borderColor: colors.field.primary },
  chipError: { borderColor: colors.status.error.fg },
  chipText: { ...typography.label, color: colors.textSecondary, textAlign: "center" },
  chipTextCompact: { fontSize: 12, lineHeight: 16 },
  chipTextOn: { color: colors.field.primary },
  pressed: { opacity: 0.86 },

  /* Evidence ladder grouped radio list */
  ladderGroup: {
    borderRadius: 12,
    borderWidth: 1,
    borderColor: VISIT_CARD_BORDER,
    backgroundColor: colors.surface,
    overflow: "hidden",
  },
  ladderGroupError: { borderColor: colors.status.error.fg },
  ladderRow: {
    minHeight: 48,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 10,
    paddingVertical: 10,
    borderLeftWidth: 3,
    borderLeftColor: "transparent",
    backgroundColor: colors.surface,
  },
  ladderRowBorder: {
    borderTopWidth: 1,
    borderTopColor: VISIT_DIVIDER,
  },
  ladderRowSelected: {
    backgroundColor: VISIT_SELECTED_BG,
    borderLeftColor: colors.field.primary,
  },
  ladderBadge: {
    width: 26,
    height: 26,
    borderRadius: 8,
    backgroundColor: "#EEF2F0",
    alignItems: "center",
    justifyContent: "center",
  },
  ladderBadgeSelected: {
    backgroundColor: colors.field.primary,
  },
  ladderBadgeText: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: "700",
    ...tabularNums,
    color: colors.textSecondary,
  },
  ladderBadgeTextSelected: {
    color: colors.field.onPrimary,
  },
  ladderDesc: {
    flex: 1,
    minWidth: 0,
    fontSize: 13.5,
    lineHeight: 18,
    fontWeight: "500",
    color: colors.text,
  },
  ladderDescSelected: {
    fontWeight: "600",
    color: colors.field.primary,
  },
  radioOuter: {
    width: 20,
    height: 20,
    borderRadius: 10,
    borderWidth: 2,
    borderColor: "#CBD5E1",
    backgroundColor: colors.surface,
    alignItems: "center",
    justifyContent: "center",
  },
  radioOuterSelected: {
    borderColor: colors.field.primary,
  },
  radioInner: {
    width: 10,
    height: 10,
    borderRadius: 5,
    backgroundColor: colors.field.primary,
  },

  nudge: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: spacing.sm,
    padding: 14,
    borderRadius: 16,
    backgroundColor: colors.status.warning.bg,
    borderWidth: 1,
    borderColor: colors.status.warning.border,
  },
  nudgeText: { flex: 1, gap: spacing.xxs },
  nudgeTitle: { ...typography.bodyStrong, color: colors.status.warning.fg },
  nudgeBody: { ...typography.body, color: colors.text },
  counter: { ...typography.caption, color: VISIT_MUTED_SLATE, textAlign: "right" },
});

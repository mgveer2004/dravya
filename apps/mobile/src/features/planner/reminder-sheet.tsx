import Ionicons from "@expo/vector-icons/Ionicons";
import { useState } from "react";
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, TextInput, View, type TextInputProps } from "react-native";
import { SheetModal } from "../../components/sheet-modal";
import { PAST_DATE_MESSAGE, isPastIstDate, normalizePlannerEventDraft, type PlannerEventCategory, type PlannerEventDraft, type PlannerPersonalEvent } from "../../storage/planner-events";
import { colors, radii, sizes, spacing, typography } from "../../theme/tokens";
import { CATEGORY_OPTIONS, categoryStyle } from "./categories";
import { searchLinkCandidates, type LinkCandidate, type LinkDirectory } from "./link-candidates";
import { EMPTY_LINK_HINT } from "./local-directory";
import { QUICK_TIMES, formatReminderDatePill } from "./reminder-format";

type ReminderSheetProps = {
  visible: boolean;
  date: string;
  todayIst: string;
  event: PlannerPersonalEvent | null;
  directory: LinkDirectory | null;
  directoryReady: boolean;
  onClose: () => void;
  onSubmit: (draft: PlannerEventDraft) => Promise<string | null>;
};

/** Offline reminder editor. Category, quick time, and a search over doctors and chemists already on the phone. */
export function ReminderSheet({ visible, date, todayIst, event, directory, directoryReady, onClose, onSubmit }: ReminderSheetProps) {
  const [title, setTitle] = useState(event?.title ?? "");
  const [category, setCategory] = useState<PlannerEventCategory>(event?.category ?? "GENERAL");
  const [time, setTime] = useState(event?.eventTime ?? "");
  const [note, setNote] = useState(event?.note ?? "");
  const [query, setQuery] = useState("");
  const [link, setLink] = useState<LinkCandidate | null>(
    event?.linkedEntityType && event.linkedEntityId
      ? { type: event.linkedEntityType, id: event.linkedEntityId, name: event.linkedEntityName ?? "", detail: null }
      : null,
  );
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const eventDate = event?.eventDate ?? date;
  const locked = isPastIstDate(eventDate, todayIst);
  const canSave = title.trim().length > 0 && !locked;
  const candidates = directory && query.trim().length > 0 ? searchLinkCandidates(directory, query, 8) : [];

  const save = async () => {
    if (locked) {
      setError(PAST_DATE_MESSAGE);
      return;
    }
    const draft: PlannerEventDraft = {
      eventDate,
      title,
      eventTime: time,
      category,
      note,
      linkedEntityType: link?.type ?? null,
      linkedEntityId: link?.id ?? null,
      linkedEntityName: link?.name ?? null,
    };
    const normalized = normalizePlannerEventDraft(draft);
    if (!normalized.ok) {
      setError(normalized.message);
      return;
    }
    setSaving(true);
    const message = await onSubmit(draft);
    setSaving(false);
    if (message) setError(message);
  };

  return (
    <SheetModal visible={visible} title={event ? "Edit Reminder" : "New Reminder"} onClose={onClose} expand>
      <ScrollView
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        automaticallyAdjustKeyboardInsets
        nestedScrollEnabled
        style={styles.scroll}
        contentContainerStyle={styles.body}
      >
        <View style={styles.datePill}>
          <Ionicons name="calendar-outline" size={14} color={colors.goldInk} />
          <Text style={styles.dateText}>{formatReminderDatePill(eventDate)}</Text>
        </View>
        {locked ? <Text style={styles.lock}>{PAST_DATE_MESSAGE}</Text> : null}
        <Text style={styles.section}>Type</Text>
        <View style={styles.chips}>
          {CATEGORY_OPTIONS.map((option) => {
            const selected = option.id === category;
            const style = categoryStyle(option.id);
            return (
              <Pressable
                key={option.id}
                accessibilityRole="button"
                accessibilityState={{ selected }}
                accessibilityLabel={option.label}
                onPress={() => setCategory(option.id)}
                style={[styles.chip, selected && styles.chipOn]}
              >
                <Ionicons name={style.icon} size={14} color={selected ? colors.goldInk : style.iconColor} />
                <Text style={[styles.chipText, selected && styles.chipTextOn]}>{option.label}</Text>
              </Pressable>
            );
          })}
        </View>
        <SheetField label="Title" icon="create-outline" value={title} onChangeText={setTitle} autoCapitalize="sentences" maxLength={120} />
        <Text style={styles.section}>Time</Text>
        <View style={styles.chips}>
          {QUICK_TIMES.map((option) => {
            const selected = time === option.value;
            return (
              <Pressable
                key={option.value}
                accessibilityRole="button"
                accessibilityState={{ selected }}
                accessibilityLabel={option.label}
                onPress={() => setTime(option.value)}
                style={[styles.chip, selected && styles.chipOn]}
              >
                <Text style={[styles.chipText, selected && styles.chipTextOn]}>{option.label}</Text>
              </Pressable>
            );
          })}
          <Pressable accessibilityRole="button" accessibilityLabel="Clear time" onPress={() => setTime("")} style={styles.chip}>
            <Text style={styles.chipText}>Clear</Text>
          </Pressable>
        </View>
        <SheetField
          label="Custom time"
          icon="time-outline"
          value={time}
          onChangeText={setTime}
          placeholder="09:30"
          autoCapitalize="none"
          keyboardType="numbers-and-punctuation"
          maxLength={5}
        />
        <SheetField label="Doctor or chemist" icon="search-outline" value={query} onChangeText={setQuery} placeholder="Search" autoCapitalize="words" />
        {link ? (
          <View style={styles.linkChip}>
            <Ionicons name={link.type === "CHEMIST" ? "storefront-outline" : "medkit-outline"} size={14} color={colors.goldText} />
            <View style={styles.linkText}>
              <Text style={styles.linkName} numberOfLines={1}>
                {link.name}
              </Text>
              {link.detail ? (
                <Text style={styles.hint} numberOfLines={1}>
                  {link.detail}
                </Text>
              ) : null}
            </View>
            <Pressable accessibilityLabel="Remove link" onPress={() => setLink(null)} hitSlop={8} style={styles.remove}>
              <Ionicons name="close" size={16} color={colors.goldText} />
            </Pressable>
          </View>
        ) : null}
        {directoryReady && directory === null ? <Text style={styles.hint}>{EMPTY_LINK_HINT}</Text> : null}
        {directoryReady && directory !== null && query.trim().length > 0 && candidates.length === 0 ? (
          <Text style={styles.hint}>No matching doctors or chemists.</Text>
        ) : null}
        {candidates.map((candidate) => (
          <Pressable
            key={`${candidate.type}:${candidate.id}`}
            style={styles.option}
            onPress={() => {
              setLink(candidate);
              setQuery("");
            }}
          >
            <Text style={styles.optionKind}>{candidate.type === "DOCTOR" ? "Doctor" : "Chemist"}</Text>
            <Text style={styles.optionName}>{candidate.name}</Text>
            {candidate.detail ? <Text style={styles.hint}>{candidate.detail}</Text> : null}
          </Pressable>
        ))}
        <SheetField label="Note" icon="document-text-outline" value={note} onChangeText={setNote} multiline maxLength={2000} placeholder="Optional note" />
        {error ? <Text style={styles.error}>{error}</Text> : null}
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ disabled: !canSave || saving }}
          disabled={!canSave || saving}
          onPress={() => void save()}
          style={[styles.cta, !canSave && styles.ctaOff]}
        >
          {saving ? <ActivityIndicator color={colors.goldInk} /> : null}
          <Text style={[styles.ctaText, !canSave && styles.ctaTextOff]}>{event ? "Update Reminder" : "Save Reminder"}</Text>
        </Pressable>
      </ScrollView>
    </SheetModal>
  );
}

function SheetField({ label, icon, multiline, onFocus, onBlur, ...inputProps }: { label: string; icon: keyof typeof Ionicons.glyphMap } & TextInputProps) {
  const [focused, setFocused] = useState(false);
  return (
    <View style={styles.field}>
      <Text style={styles.fieldLabel}>{label}</Text>
      <View style={[styles.fieldRow, multiline ? styles.fieldMultiline : null, focused && styles.fieldFocused]}>
        <Ionicons name={icon} size={18} color={focused ? colors.goldText : colors.textMuted} style={multiline ? styles.fieldIconTop : null} />
        <TextInput
          accessibilityLabel={label}
          placeholderTextColor={colors.placeholder}
          selectionColor={colors.goldFocus}
          style={[styles.fieldInput, multiline ? styles.fieldInputMulti : null]}
          multiline={multiline}
          textAlignVertical={multiline ? "top" : "center"}
          {...inputProps}
          onFocus={(e) => {
            setFocused(true);
            onFocus?.(e);
          }}
          onBlur={(e) => {
            setFocused(false);
            onBlur?.(e);
          }}
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  scroll: { flexGrow: 0 },
  body: { gap: spacing.sm, paddingBottom: spacing.md },
  datePill: {
    alignSelf: "flex-start",
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.xxs,
    backgroundColor: colors.goldHero,
    borderRadius: radii.pill,
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xxs,
  },
  dateText: { ...typography.label, color: colors.goldInk },
  lock: { ...typography.caption, color: colors.textMuted },
  section: { ...typography.label, color: colors.textSecondary },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: spacing.xs },
  chip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    minHeight: 36,
    paddingHorizontal: spacing.sm,
    borderRadius: radii.pill,
    borderWidth: 1,
    borderColor: colors.borderWarm,
    backgroundColor: colors.surfaceTint,
  },
  chipOn: { backgroundColor: colors.goldHero, borderColor: colors.goldHero },
  chipText: { ...typography.label, color: colors.text },
  chipTextOn: { color: colors.goldInk },
  field: { gap: spacing.xxs },
  fieldLabel: { ...typography.label, color: colors.textSecondary },
  fieldRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.xs,
    minHeight: sizes.input,
    paddingHorizontal: spacing.sm,
    borderWidth: 1,
    borderColor: colors.borderInput,
    borderRadius: radii.md,
    backgroundColor: colors.inputFill,
  },
  fieldMultiline: { alignItems: "flex-start", paddingVertical: spacing.sm, minHeight: 88 },
  fieldFocused: { borderWidth: 1.5, borderColor: colors.goldFocus },
  fieldIconTop: { marginTop: 2 },
  fieldInput: { flex: 1, ...typography.body, color: colors.text, paddingVertical: 0 },
  fieldInputMulti: { minHeight: 64 },
  linkChip: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.xs,
    backgroundColor: colors.goldBadge,
    borderRadius: radii.lg,
    borderWidth: 1,
    borderColor: colors.goldBorder,
    paddingLeft: spacing.sm,
    paddingVertical: spacing.xs,
  },
  linkText: { flex: 1, minWidth: 0 },
  linkName: { ...typography.bodyStrong, color: colors.text },
  remove: { width: 44, height: 36, alignItems: "center", justifyContent: "center" },
  option: { minHeight: 44, justifyContent: "center", paddingVertical: spacing.xxs },
  optionKind: { ...typography.micro, color: colors.goldText },
  optionName: { ...typography.bodyStrong, color: colors.text },
  hint: { ...typography.caption, color: colors.textMuted },
  error: { ...typography.caption, color: colors.status.error.fg },
  cta: {
    minHeight: sizes.button,
    borderRadius: radii.md,
    backgroundColor: colors.goldHero,
    alignItems: "center",
    justifyContent: "center",
    flexDirection: "row",
    gap: spacing.xs,
  },
  ctaOff: { backgroundColor: colors.field.disabled },
  ctaText: { ...typography.button, fontWeight: "700", color: colors.goldInk },
  ctaTextOff: { color: colors.field.onDisabled },
});

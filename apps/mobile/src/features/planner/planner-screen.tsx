import Ionicons from "@expo/vector-icons/Ionicons";
import * as Crypto from "expo-crypto";
import { useMemo, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { ConfirmModal } from "../../components/confirm-modal";
import { PageScreen } from "../../components/page-screen";
import { SegmentedToggle } from "../../components/segmented-toggle";
import { useUserId } from "../../home/use-home-data";
import { database } from "../../services/runtime";
import {
  PAST_DATE_MESSAGE,
  deletePlannerEvent,
  insertPlannerEvent,
  isPastIstDate,
  updatePlannerEvent,
  type PlannerEventDraft,
  type PlannerPersonalEvent,
} from "../../storage/planner-events";
import { colors, radii, spacing, typography } from "../../theme/tokens";
import { getCurrentIstDateString } from "../../utils/ist-date";
import { CalendarStrip } from "./calendar-strip";
import { buildCalendar, stepCalendar, visibleDateRange, type CalendarMode } from "./calendar";
import { EventCard } from "./event-card";
import type { LinkDirectory } from "./link-candidates";
import { linkDirectoryOrNull, loadLocalLinkDirectory } from "./local-directory";
import { ReminderSheet } from "./reminder-sheet";
import { NO_REMINDERS_MESSAGE, deleteReminderConfirm, plannerDayAccess } from "./screen-model";
import { usePlannerEvents, usePlannerRoutes } from "./use-planner-data";

const MODES = [
  { value: "week" as const, label: "Week" },
  { value: "month" as const, label: "Month" },
];

/** Personal reminders and meetings. Assigned routes stay on Home and Start Route. */
export function PlannerScreen() {
  const userId = useUserId();
  const [mode, setMode] = useState<CalendarMode>("week");
  const [selected, setSelected] = useState(getCurrentIstDateString);
  const [sheet, setSheet] = useState<PlannerPersonalEvent | "add" | null>(null);
  const [pendingDelete, setPendingDelete] = useState<PlannerPersonalEvent | null>(null);
  const [directory, setDirectory] = useState<LinkDirectory | null>(null);
  const [directoryReady, setDirectoryReady] = useState(false);
  const range = useMemo(() => visibleDateRange(mode, selected), [mode, selected]);
  const routeSync = usePlannerRoutes(range);
  const reminders = usePlannerEvents(selected, range);
  const today = getCurrentIstDateString();
  const calendar = useMemo(
    () => buildCalendar({ mode, selectedDate: selected, today, reminderDates: reminders.dates }),
    [mode, selected, today, reminders.dates],
  );
  const access = plannerDayAccess(selected, today);

  const openSheet = async (event: PlannerPersonalEvent | "add") => {
    if (!access.canWrite) return;
    setSheet(event);
    if (!userId) {
      setDirectory(null);
      setDirectoryReady(true);
      return;
    }
    try {
      const db = await database.get();
      setDirectory(linkDirectoryOrNull(await loadLocalLinkDirectory(db, userId)));
    } catch {
      setDirectory(null);
    } finally {
      setDirectoryReady(true);
    }
  };

  const save = async (draft: PlannerEventDraft): Promise<string | null> => {
    if (isPastIstDate(draft.eventDate, getCurrentIstDateString())) return PAST_DATE_MESSAGE;
    try {
      const db = await database.get();
      if (sheet && sheet !== "add") {
        const updated = await updatePlannerEvent(db, sheet.id, draft);
        if (!updated) return "That reminder is no longer on this phone.";
      } else {
        await insertPlannerEvent(db, Crypto.randomUUID(), draft);
      }
      reminders.reload();
      setSheet(null);
      return null;
    } catch (err) {
      return err instanceof Error ? err.message : "Couldn't save this reminder.";
    }
  };

  const remove = (event: PlannerPersonalEvent) => {
    if (!access.canWrite) return;
    setPendingDelete(event);
  };

  const confirmDelete = () => {
    const event = pendingDelete;
    setPendingDelete(null);
    if (!event) return;
    void (async () => {
      const db = await database.get();
      await deletePlannerEvent(db, event.id);
      reminders.reload();
    })();
  };

  const deleteCopy = pendingDelete ? deleteReminderConfirm(pendingDelete.title) : null;

  return (
    <PageScreen title="My Planner" showBack refreshing={routeSync.refreshing} onRefresh={() => { routeSync.refresh(); reminders.reload(); }}>
      <View style={styles.body}>
        <SegmentedToggle options={MODES} value={mode} onChange={setMode} />
        <CalendarStrip
          calendar={calendar}
          onSelect={setSelected}
          onStep={(direction) => setSelected((current) => stepCalendar(mode, current, direction))}
          onJumpToToday={() => setSelected(getCurrentIstDateString())}
        />
        <View style={styles.section}>
          <View style={styles.sectionHeader}>
            <Text style={styles.sectionTitle}>My Reminders & Events</Text>
            {access.canWrite ? (
              <Pressable accessibilityLabel="Add reminder" onPress={() => void openSheet("add")} style={styles.add}>
                <Ionicons name="add" size={18} color={colors.goldInk} />
                <Text style={styles.addText}>Add</Text>
              </Pressable>
            ) : (
              <View style={styles.lockPill} accessibilityLabel={access.lockLabel}>
                <Text style={styles.lockText}>{access.lockLabel}</Text>
              </View>
            )}
          </View>
          {reminders.events.length === 0 ? <Text style={styles.empty}>{NO_REMINDERS_MESSAGE}</Text> : null}
          {reminders.events.map((event) => (
            <EventCard
              key={event.id}
              event={event}
              canWrite={access.canWrite}
              onEdit={() => void openSheet(event)}
              onDelete={() => remove(event)}
            />
          ))}
        </View>
      </View>
      <ConfirmModal
        visible={deleteCopy !== null}
        title={deleteCopy?.title ?? "Delete reminder"}
        message={deleteCopy?.message ?? ""}
        confirmLabel={deleteCopy?.confirmLabel ?? "Delete"}
        icon="trash-outline"
        tone="destructive"
        onCancel={() => setPendingDelete(null)}
        onConfirm={confirmDelete}
      />
      <ReminderSheet
        key={sheet === null ? "closed" : sheet === "add" ? `add-${selected}` : sheet.id}
        visible={sheet !== null}
        date={selected}
        todayIst={today}
        event={sheet && sheet !== "add" ? sheet : null}
        directory={directory}
        directoryReady={directoryReady}
        onClose={() => setSheet(null)}
        onSubmit={save}
      />
    </PageScreen>
  );
}

const styles = StyleSheet.create({
  body: { gap: spacing.sm },
  section: { gap: spacing.sm },
  sectionHeader: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: spacing.sm },
  sectionTitle: { ...typography.heading, color: colors.text, flex: 1 },
  add: {
    flexDirection: "row",
    alignItems: "center",
    gap: 2,
    backgroundColor: colors.goldHero,
    borderRadius: radii.pill,
    paddingHorizontal: spacing.sm,
    minHeight: 36,
  },
  addText: { ...typography.label, color: colors.goldInk },
  lockPill: {
    backgroundColor: colors.surfaceTint,
    borderRadius: radii.pill,
    borderWidth: 1,
    borderColor: colors.borderWarm,
    paddingHorizontal: spacing.sm,
    minHeight: 32,
    justifyContent: "center",
  },
  lockText: { ...typography.caption, color: colors.textMuted },
  empty: { ...typography.body, color: colors.textMuted },
});

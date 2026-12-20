import Ionicons from "@expo/vector-icons/Ionicons";
import { useMemo, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { Banner } from "../../components/banner";
import { PageScreen } from "../../components/page-screen";
import { PressableScale } from "../../components/pressable-scale";
import { useGuardedNavigate } from "../../hooks/use-guarded-navigate";
import { colors, fontScale, radii, shadows, spacing, tabularNums, touchTarget, typography } from "../../theme/tokens";
import { getCurrentIstDateString } from "../../utils/ist-date";
import { EodBagCard } from "../eod/components/eod-bag-card";
import { EodDateBar } from "../eod/components/eod-date-bar";
import { EodDatePickerSheet } from "../eod/components/eod-date-picker-sheet";
import { EodDivertedList } from "../eod/components/eod-diverted-list";
import { EodHeaderCard } from "../eod/components/eod-header-card";
import { EodKpiGrid } from "../eod/components/eod-kpi-grid";
import { EodStateCard } from "../eod/components/eod-state-card";
import { EodCard } from "../eod/components/eod-ui";
import { EodVisitList } from "../eod/components/eod-visit-list";
import { clampEodDate, eodDayLabel, eodStepState, shiftEodDate } from "../eod/eod-helpers";
import { EOD_DETAIL_MISSING, NO_ROUTE_MESSAGE, type EodVisitCard } from "../eod/screen-model";
import { buildAsmEodView, resolveActiveMrMeta, resolveInitialEodDate, type ActiveMrMeta, type AsmEodView, type EodCoachingNoteCard } from "./asm-mr-eod";
import { isMrId } from "./asm-mr-profile";
import { AsmMrSwitcherSheet } from "./asm-mr-switcher-sheet";
import { AsmQuestionnaireSheet } from "./asm-questionnaire-sheet";
import { buildTeamRoster } from "./asm-team-roster";
import { useAsmHomeView } from "./use-asm-home-view";
import { useAsmMrEod } from "./use-asm-mr-eod";

const AVATAR_SIZE = 48;
const MR_NOT_FOUND = "This MR could not be found. Go back and pick an MR from your team.";
const MR_NOTE_LABEL = "MR's EOD note";

/**
 * One MR's server EOD for an IST day in the last 60 (default today). The MR switcher swaps the MR in place and keeps
 * the day; the roster comes from the cached ASM Home snapshot, so only the EOD itself is requested.
 */
export function AsmMrEodView({ mrId, dateParam }: { mrId: string; dateParam: string }) {
  const open = useGuardedNavigate();
  const home = useAsmHomeView();
  const todayIst = getCurrentIstDateString();

  const routeKey = `${mrId}|${dateParam}`;
  const [seenRouteKey, setSeenRouteKey] = useState(routeKey);
  const [activeMrId, setActiveMrId] = useState(mrId);
  const [requested, setRequested] = useState(() => resolveInitialEodDate(dateParam, todayIst));
  if (routeKey !== seenRouteKey) {
    setSeenRouteKey(routeKey);
    setActiveMrId(mrId);
    setRequested(resolveInitialEodDate(dateParam, todayIst));
  }
  const [pickerOpen, setPickerOpen] = useState(false);
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const [questionnaire, setQuestionnaire] = useState<{ visit: EodVisitCard; open: boolean } | null>(null);

  const selected = clampEodDate(requested, todayIst);
  const steps = eodStepState(selected, todayIst);
  const validId = isMrId(activeMrId);
  const eod = useAsmMrEod(activeMrId, selected, todayIst);
  const { report } = eod;

  const source = home.loaded?.data ?? null;
  const stale = home.view?.stale ?? false;
  const rosterRows = useMemo(
    () => (source || home.territory ? buildTeamRoster(source, home.territory, { isStaleDay: stale }).rows : []),
    [source, home.territory, stale],
  );
  const meta = resolveActiveMrMeta(activeMrId, rosterRows, report.response);
  const asmView = useMemo(
    () => (report.response ? buildAsmEodView(report.response, todayIst, meta.fullName) : null),
    [report.response, todayIst, meta.fullName],
  );

  const step = (delta: -1 | 1) => setRequested((current) => shiftEodDate(current, delta, getCurrentIstDateString()));
  const jumpTo = (date: string) => setRequested(clampEodDate(date, getCurrentIstDateString()));
  const switchMr = (nextMrId: string) => {
    setQuestionnaire(null);
    setActiveMrId(nextMrId);
  };

  return (
    <PageScreen
      title="Daily EOD Report"
      showBack
      backFallback="/(asm)/eod-reports"
      refreshing={report.refreshing}
      onRefresh={validId ? eod.refresh : undefined}
      headerRight={
        validId ? (
          <View style={styles.actions}>
            <HeaderAction icon="person-circle-outline" label={`Open ${meta.fullName}'s profile`} onPress={() => open(`/(asm)/mr/${activeMrId}`)} />
            <HeaderAction icon="chatbubble-ellipses-outline" label={`Chat with ${meta.fullName}`} onPress={() => open(`/(asm)/messages/${activeMrId}`)} />
          </View>
        ) : null
      }
    >
      <View style={styles.body}>
        <MrSwitcherCard meta={meta} canSwitch={rosterRows.length > 0} onPress={() => setSwitcherOpen(true)} />
        <EodDateBar
          label={eodDayLabel(selected, todayIst)}
          canGoOlder={steps.canGoOlder}
          canGoNewer={steps.canGoNewer}
          showToday={selected !== todayIst}
          onOlder={() => step(-1)}
          onNewer={() => step(1)}
          onOpenPicker={() => setPickerOpen(true)}
          onToday={() => jumpTo(todayIst)}
        />
        {!validId ? <EodStateCard kind="empty" message={MR_NOT_FOUND} /> : null}
        {validId && report.status === "loading" ? <EodStateCard kind="loading" /> : null}
        {validId && report.status === "error" && report.message ? (
          eod.canRetry ? (
            <EodStateCard kind="error" message={report.message} onRetry={eod.retry} />
          ) : (
            <EodStateCard kind="empty" message={report.message} />
          )
        ) : null}
        {report.status === "ready" && report.message ? <Banner tone="warning" message={report.message} /> : null}
        {validId && asmView ? (
          <AsmEodBody asmView={asmView} onRetry={eod.retry} onPressQuestionnaire={(visit) => setQuestionnaire({ visit, open: true })} />
        ) : null}
      </View>
      <EodDatePickerSheet
        visible={pickerOpen}
        selectedDate={selected}
        todayIst={todayIst}
        onSelect={jumpTo}
        onClose={() => setPickerOpen(false)}
      />
      <AsmMrSwitcherSheet
        visible={switcherOpen}
        rows={rosterRows}
        activeMrId={activeMrId}
        onSelect={switchMr}
        onClose={() => setSwitcherOpen(false)}
      />
      <AsmQuestionnaireSheet
        visible={questionnaire?.open ?? false}
        visit={questionnaire?.visit ?? null}
        onClose={() => setQuestionnaire((current) => (current ? { ...current, open: false } : null))}
      />
    </PageScreen>
  );
}

function AsmEodBody({
  asmView,
  onRetry,
  onPressQuestionnaire,
}: {
  asmView: AsmEodView;
  onRetry: () => void;
  onPressQuestionnaire: (visit: EodVisitCard) => void;
}) {
  const { view, coachingNotes } = asmView;
  if (view.kind === "unavailable") return <EodStateCard kind="error" message={EOD_DETAIL_MISSING} onRetry={onRetry} />;
  if (view.kind === "no-route") {
    return (
      <>
        <EodHeaderCard header={view.header} noteLabel={MR_NOTE_LABEL} />
        <EodStateCard kind="empty" message={NO_ROUTE_MESSAGE} />
      </>
    );
  }
  return (
    <>
      <EodHeaderCard header={view.header} noteLabel={MR_NOTE_LABEL} />
      <EodKpiGrid kpis={view.kpis} />
      <EodBagCard bag={view.bag} />
      {coachingNotes.length > 0 ? <CoachingNotesCard notes={coachingNotes} /> : null}
      <EodVisitList
        title="Doctors Visited"
        icon="medkit-outline"
        visits={view.doctorVisits}
        empty={view.doctorsEmpty}
        onPressQuestionnaire={onPressQuestionnaire}
      />
      <EodVisitList title="Chemist Audits" icon="storefront-outline" visits={view.chemistAudits} empty={view.chemistsEmpty} />
      {view.divertedStops.length > 0 ? <EodDivertedList stops={view.divertedStops} /> : null}
    </>
  );
}

function HeaderAction({ icon, label, onPress }: { icon: keyof typeof Ionicons.glyphMap; label: string; onPress: () => void }) {
  return (
    <PressableScale accessibilityRole="button" accessibilityLabel={label} onPress={onPress} style={styles.action}>
      <Ionicons name={icon} size={22} color={colors.goldText} />
    </PressableScale>
  );
}

function MrSwitcherCard({ meta, canSwitch, onPress }: { meta: ActiveMrMeta; canSwitch: boolean; onPress: () => void }) {
  const details = [meta.areaCodeLabel, meta.employeeCode].filter(Boolean).join(", ");
  return (
    <PressableScale
      accessibilityRole="button"
      accessibilityLabel={`Viewing ${meta.fullName}${details ? `, ${details}` : ""}. Switch MR`}
      accessibilityState={{ disabled: !canSwitch }}
      disabled={!canSwitch}
      onPress={onPress}
      style={styles.switcher}
    >
      <View style={styles.avatar}>
        <Text style={styles.initials} maxFontSizeMultiplier={fontScale.header}>
          {meta.initials}
        </Text>
      </View>
      <View style={styles.identity}>
        <Text style={styles.eyebrow} maxFontSizeMultiplier={fontScale.header}>
          Viewing MR
        </Text>
        <Text style={styles.name} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
          {meta.fullName}
        </Text>
        {meta.areaCodeLabel || meta.employeeCode ? (
          <View style={styles.metaRow}>
            {meta.areaCodeLabel ? (
              <View style={styles.chip}>
                <Text style={styles.chipText} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
                  {meta.areaCodeLabel}
                </Text>
              </View>
            ) : null}
            {meta.employeeCode ? (
              <Text style={styles.code} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
                {meta.employeeCode}
              </Text>
            ) : null}
          </View>
        ) : null}
      </View>
      {canSwitch ? (
        <View style={styles.switchPill}>
          <Text style={styles.switchText} maxFontSizeMultiplier={fontScale.header}>
            Switch
          </Text>
          <Ionicons name="chevron-down" size={14} color={colors.espressoGold} />
        </View>
      ) : null}
    </PressableScale>
  );
}

function CoachingNotesCard({ notes }: { notes: readonly EodCoachingNoteCard[] }) {
  return (
    <EodCard title="Coaching Notes" icon="school-outline" count={notes.length}>
      <Text style={styles.coachingHint}>Gentle nudges from this day&apos;s forms. They never affect the MR&apos;s KPIs.</Text>
      {notes.map((note) => (
        <View key={note.id} style={styles.coachingNote}>
          <View style={styles.coachingTop}>
            <Text style={styles.coachingDoctor} numberOfLines={1}>
              {note.doctorName}
            </Text>
            <Text style={styles.coachingMeta} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
              {note.meta}
            </Text>
          </View>
          <Text style={styles.coachingMessage}>{note.message}</Text>
        </View>
      ))}
    </EodCard>
  );
}

const styles = StyleSheet.create({
  body: { gap: spacing.sm },
  actions: { flexDirection: "row", alignItems: "center", marginRight: -spacing.xs },
  action: { width: touchTarget.min, height: touchTarget.min, alignItems: "center", justifyContent: "center", borderRadius: radii.pill },
  switcher: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    padding: spacing.md,
    borderRadius: radii.lg,
    backgroundColor: colors.espresso,
    borderWidth: 1,
    borderColor: colors.espressoBorder,
    ...shadows.card,
  },
  avatar: {
    width: AVATAR_SIZE,
    height: AVATAR_SIZE,
    borderRadius: radii.pill,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.espressoDivider,
    borderWidth: 1,
    borderColor: colors.espressoGold,
  },
  initials: { ...typography.heading, color: colors.espressoGold },
  identity: { flex: 1, minWidth: 0, gap: 2 },
  eyebrow: { ...typography.eyebrow, color: colors.onEspressoMuted },
  name: { ...typography.heading, color: colors.onEspresso },
  metaRow: { flexDirection: "row", alignItems: "center", gap: spacing.xs, marginTop: 2 },
  chip: {
    flexShrink: 1,
    paddingHorizontal: spacing.xs,
    paddingVertical: 2,
    borderRadius: radii.pill,
    borderWidth: 1,
    borderColor: colors.espressoBorder,
    backgroundColor: colors.espressoDivider,
  },
  chipText: { ...typography.micro, ...tabularNums, color: colors.espressoGold },
  code: { ...typography.caption, ...tabularNums, color: colors.onEspressoMuted, flexShrink: 1 },
  switchPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.xxs,
    minHeight: 32,
    paddingHorizontal: spacing.sm,
    borderRadius: radii.pill,
    borderWidth: 1,
    borderColor: colors.espressoBorder,
  },
  switchText: { ...typography.label, color: colors.espressoGold },
  coachingHint: { ...typography.caption, color: colors.textMuted },
  coachingNote: {
    gap: spacing.xxs,
    padding: spacing.sm,
    borderRadius: radii.md,
    backgroundColor: colors.surfaceTint,
    borderLeftWidth: 3,
    borderLeftColor: colors.goldRing,
  },
  coachingTop: { flexDirection: "row", alignItems: "center", gap: spacing.xs },
  coachingDoctor: { ...typography.bodyStrong, color: colors.text, flex: 1, minWidth: 0 },
  coachingMeta: { ...typography.label, ...tabularNums, color: colors.textSecondary },
  coachingMessage: { ...typography.body, color: colors.text, lineHeight: 21 },
});

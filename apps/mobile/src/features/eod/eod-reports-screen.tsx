import { useState } from "react";
import { StyleSheet, View } from "react-native";
import { Banner } from "../../components/banner";
import { PageScreen } from "../../components/page-screen";
import { spacing } from "../../theme/tokens";
import { getCurrentIstDateString } from "../../utils/ist-date";
import { EodBagCard } from "./components/eod-bag-card";
import { EodDateBar } from "./components/eod-date-bar";
import { EodDatePickerSheet } from "./components/eod-date-picker-sheet";
import { EodDivertedList } from "./components/eod-diverted-list";
import { EodHeaderCard } from "./components/eod-header-card";
import { EodKpiGrid } from "./components/eod-kpi-grid";
import { EodPendingBanner } from "./components/eod-pending-banner";
import { EodStateCard } from "./components/eod-state-card";
import { EodVisitList } from "./components/eod-visit-list";
import { clampEodDate, eodDayLabel, eodStepState, shiftEodDate } from "./eod-helpers";
import { buildEodView, EOD_DETAIL_MISSING, NO_ROUTE_MESSAGE, type EodView } from "./screen-model";
import { useEodReport } from "./use-eod-report";

/** The MR's own server EOD for one IST day in the last 60, defaulting to today. */
export function EodReportsScreen() {
  const todayIst = getCurrentIstDateString();
  const [requested, setRequested] = useState(todayIst);
  const [pickerOpen, setPickerOpen] = useState(false);
  const selected = clampEodDate(requested, todayIst);
  const steps = eodStepState(selected, todayIst);
  const eod = useEodReport(selected, todayIst);
  const { report } = eod;
  const view = report.response ? buildEodView(report.response, todayIst) : null;

  const step = (delta: -1 | 1) => setRequested((current) => shiftEodDate(current, delta, getCurrentIstDateString()));
  const jumpTo = (date: string) => setRequested(clampEodDate(date, getCurrentIstDateString()));

  return (
    <PageScreen title="EOD Reports" showBack refreshing={report.refreshing} onRefresh={eod.refresh}>
      <View style={styles.body}>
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
        {eod.pendingMessage ? <EodPendingBanner message={eod.pendingMessage} syncing={eod.syncing} onSyncNow={eod.syncNow} /> : null}
        {report.status === "loading" ? <EodStateCard kind="loading" /> : null}
        {report.status === "error" && report.message ? <EodStateCard kind="error" message={report.message} onRetry={eod.retry} /> : null}
        {report.status === "ready" && report.message ? <Banner tone="warning" message={report.message} /> : null}
        {view ? <EodReportBody view={view} onRetry={eod.retry} /> : null}
      </View>
      <EodDatePickerSheet
        visible={pickerOpen}
        selectedDate={selected}
        todayIst={todayIst}
        onSelect={jumpTo}
        onClose={() => setPickerOpen(false)}
      />
    </PageScreen>
  );
}

function EodReportBody({ view, onRetry }: { view: EodView; onRetry: () => void }) {
  if (view.kind === "unavailable") return <EodStateCard kind="error" message={EOD_DETAIL_MISSING} onRetry={onRetry} />;
  if (view.kind === "no-route") {
    return (
      <>
        <EodHeaderCard header={view.header} />
        <EodStateCard kind="empty" message={NO_ROUTE_MESSAGE} />
      </>
    );
  }
  return (
    <>
      <EodHeaderCard header={view.header} />
      <EodKpiGrid kpis={view.kpis} />
      <EodBagCard bag={view.bag} />
      <EodVisitList title="Doctors Visited" icon="medkit-outline" visits={view.doctorVisits} empty={view.doctorsEmpty} />
      <EodVisitList title="Chemist Audits" icon="storefront-outline" visits={view.chemistAudits} empty={view.chemistsEmpty} />
      {view.divertedStops.length > 0 ? <EodDivertedList stops={view.divertedStops} /> : null}
    </>
  );
}

const styles = StyleSheet.create({
  body: { gap: spacing.sm },
});

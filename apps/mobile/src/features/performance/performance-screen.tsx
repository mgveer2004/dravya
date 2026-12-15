import { shiftMonthYear } from "@dravya/shared";
import { useState } from "react";
import { ActivityIndicator, StyleSheet, Text, View } from "react-native";
import { Banner } from "../../components/banner";
import { PageScreen } from "../../components/page-screen";
import { SegmentedToggle } from "../../components/segmented-toggle";
import { colors, spacing, typography } from "../../theme/tokens";
import { getCurrentIstDateString } from "../../utils/ist-date";
import { PerformanceHero } from "./performance-hero";
import { PerformanceKpis } from "./performance-kpis";
import { PerformanceMonthBar } from "./performance-month-bar";
import { PerformanceTerritories } from "./performance-territories";
import { buildPerformanceView, performanceMonthNav } from "./screen-model";
import { usePerformance } from "./use-performance-data";

const PERIODS = [
  { value: "month" as const, label: "This Month" },
  { value: "today" as const, label: "Today" },
];

/** Live MR scorecard. Targets appear only when an ASM has assigned them. */
export function PerformanceScreen() {
  const currentMonth = getCurrentIstDateString().slice(0, 7);
  const [period, setPeriod] = useState<"month" | "today">("month");
  const [selectedMonth, setSelectedMonth] = useState(currentMonth);
  const nav = performanceMonthNav(selectedMonth, currentMonth);
  const data = usePerformance(period, period === "month" ? nav.monthYear : currentMonth);
  const view = data.response ? buildPerformanceView(data.response) : null;

  const stepMonth = (delta: -1 | 1) => {
    setSelectedMonth((current) => {
      const nowMonth = getCurrentIstDateString().slice(0, 7);
      const aligned = performanceMonthNav(current, nowMonth);
      if (delta < 0 && !aligned.canGoOlder) return aligned.monthYear;
      if (delta > 0 && !aligned.canGoNewer) return aligned.monthYear;
      return performanceMonthNav(shiftMonthYear(aligned.monthYear, delta), nowMonth).monthYear;
    });
  };

  return (
    <PageScreen title="My Performance" showBack refreshing={data.refreshing} onRefresh={data.refresh}>
      <View style={styles.body}>
        <SegmentedToggle options={PERIODS} value={period} onChange={setPeriod} />
        {period === "month" ? (
          <PerformanceMonthBar
            label={nav.label}
            canGoOlder={nav.canGoOlder}
            canGoNewer={nav.canGoNewer}
            onOlder={() => stepMonth(-1)}
            onNewer={() => stepMonth(1)}
          />
        ) : null}
        {data.banner ? <Banner tone="info" message={data.banner} /> : null}
        {!data.ready && !view ? <ActivityIndicator color={colors.goldText} /> : null}
        {data.ready && !view && !data.banner ? <Text style={styles.empty}>Could not load your scorecard. Pull to refresh.</Text> : null}
        {view ? (
          <>
            <PerformanceHero hero={view.hero} showMonthEyebrow={period !== "month"} />
            <PerformanceKpis kpis={view.kpis} />
            <PerformanceTerritories territories={view.territories} empty={view.emptyTerritories} />
          </>
        ) : null}
      </View>
    </PageScreen>
  );
}

const styles = StyleSheet.create({
  body: { gap: spacing.sm },
  empty: { ...typography.body, color: colors.textMuted },
});

import { ScrollView, StyleSheet, Text, View } from "react-native";
import { Button } from "../../components/button";
import { ProgressBar } from "../../components/home-ui";
import { SheetModal } from "../../components/sheet-modal";
import type { AsmHomeView } from "../../home/asm-home-state";
import { colors, spacing, tabularNums, typography } from "../../theme/tokens";

type AsmVisitsSheetProps = {
  visible: boolean;
  view: AsmHomeView;
  onClose: () => void;
};

/** Visits Met breakdown: each MR's met / planned targets today, with did-not-meet and diverted counts. */
export function AsmVisitsSheet({ visible, view, onClose }: AsmVisitsSheetProps) {
  const totals = view.kpi.visitsToday;
  const rows = [...view.team].sort((a, b) => b.planned - a.planned || a.name.localeCompare(b.name));

  return (
    <SheetModal visible={visible} title="Visits Met Today" onClose={onClose} expand>
      <Text style={styles.summary}>
        {totals
          ? `${totals.met} of ${totals.planned} planned doctor & chemist targets met${totals.rate === null ? "" : ` (${totals.rate}%)`}.`
          : "Today's numbers load when you're online."}
      </Text>
      <ScrollView style={styles.list} contentContainerStyle={styles.listContent}>
        {rows.length === 0 ? <Text style={styles.muted}>No MRs are reporting to you yet.</Text> : null}
        {rows.map((row) => (
          <View key={row.mrId} style={styles.row}>
            <View style={styles.rowTop}>
              <Text style={styles.name} numberOfLines={1}>
                {row.name}
              </Text>
              <Text style={styles.ratio}>{row.planned > 0 ? `${row.met} / ${row.planned}` : "No targets"}</Text>
            </View>
            {row.planned > 0 ? <ProgressBar progress={row.met / row.planned} label={`${row.met} of ${row.planned} targets met`} /> : null}
            {row.didNotMeet > 0 || row.diverted > 0 ? (
              <Text style={styles.muted}>
                {row.didNotMeet} did not meet · {row.diverted} diverted
              </Text>
            ) : null}
          </View>
        ))}
      </ScrollView>
      <Button label="Close" variant="secondary" onPress={onClose} />
    </SheetModal>
  );
}

const styles = StyleSheet.create({
  summary: { ...typography.body, color: colors.textSecondary },
  list: { flexGrow: 0 },
  listContent: { gap: spacing.sm, paddingBottom: spacing.xs },
  row: { gap: spacing.xxs, paddingVertical: spacing.xs, borderBottomWidth: 1, borderBottomColor: colors.hairlineWarm },
  rowTop: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: spacing.xs },
  name: { ...typography.bodyStrong, color: colors.text, flex: 1 },
  ratio: { ...typography.label, ...tabularNums, color: colors.text },
  muted: { ...typography.caption, color: colors.textMuted },
});

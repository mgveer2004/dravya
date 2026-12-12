import { ActivityIndicator, StyleSheet, Text, View } from "react-native";
import { colors, spacing, typography } from "../../../theme/tokens";
import { useStockHistory } from "../use-directory-data";
import { ProfileCard } from "./profile-chrome";

/** Shelf-stock history card (ASM and above read it; an MR sees a short note because the API refuses MRs by design). */
export function StockHistorySection({ kind, id }: { kind: "doctor" | "chemist"; id: string }) {
  const { allowed, rows, isLoading, error } = useStockHistory(kind, id);
  return (
    <ProfileCard title="Stock history">
      {!allowed ? <Text style={styles.muted}>Shelf stock history is reviewed by your ASM. Your stock counts are recorded with each visit.</Text> : null}
      {isLoading ? <ActivityIndicator color={colors.goldText} /> : null}
      {!isLoading && error ? <Text style={styles.muted}>Stock history is unavailable right now.</Text> : null}
      {allowed && !isLoading && !error && rows.length === 0 ? <Text style={styles.muted}>No stock checks recorded yet.</Text> : null}
      {rows.map((row) => (
        <View key={row.id} style={styles.row}>
          <View style={styles.text}>
            <Text style={styles.title} numberOfLines={1}>
              {row.product}
            </Text>
            <Text style={styles.sub} numberOfLines={1}>
              {row.packaging} · {row.date}
            </Text>
          </View>
          <Text style={styles.qty}>{row.quantity}</Text>
        </View>
      ))}
    </ProfileCard>
  );
}

const styles = StyleSheet.create({
  muted: { ...typography.body, color: colors.textSecondary },
  row: { flexDirection: "row", alignItems: "center", gap: spacing.sm, paddingVertical: spacing.xs, borderTopWidth: 1, borderTopColor: colors.hairlineWarm },
  text: { flex: 1 },
  title: { ...typography.bodyStrong, color: colors.text },
  sub: { ...typography.caption, color: colors.textSecondary },
  qty: { ...typography.heading, color: colors.text, fontVariant: ["tabular-nums"] },
});

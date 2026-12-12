import Ionicons from "@expo/vector-icons/Ionicons";
import { StyleSheet, Text, View } from "react-native";
import { Checkbox } from "../../../components/checkbox";
import { colors, fontScale, radii, spacing, typography } from "../../../theme/tokens";
import { CONSENT_LABEL, type ConsentDraft } from "../add-entity";

type Props = { who: "doctor" | "chemist"; value: ConsentDraft; onChange: (value: ConsentDraft) => void; error?: string | null };

/** DPDP Act 2023 consent: one required checkbox, captured in person and queued as an append-only consent record. */
export function ConsentField({ who, value, onChange, error }: Props) {
  return (
    <View style={[styles.card, error ? styles.cardError : null]}>
      <View style={styles.header}>
        <Ionicons name="shield-checkmark-outline" size={20} color={colors.goldText} />
        <Text style={styles.title} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
          Data consent (DPDP)
        </Text>
      </View>
      <Checkbox checked={value.dataProcessing} onChange={(dataProcessing) => onChange({ dataProcessing })} label={CONSENT_LABEL[who]} />
      {error ? (
        <Text style={styles.error} accessibilityLiveRegion="polite">
          {error}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  card: { gap: spacing.xs, padding: spacing.md, borderRadius: radii.lg, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface },
  cardError: { borderColor: colors.danger },
  header: { flexDirection: "row", alignItems: "center", gap: spacing.xs },
  title: { flexShrink: 1, ...typography.heading, color: colors.text },
  error: { ...typography.caption, color: colors.danger },
});

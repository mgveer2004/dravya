import Ionicons from "@expo/vector-icons/Ionicons";
import { useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { Banner } from "../../components/banner";
import { Button } from "../../components/button";
import { Checkbox } from "../../components/checkbox";
import { FormScreen } from "../../components/form-screen";
import { DPDP_EMPLOYEE_NOTICE_VERSION } from "../../session/dpdp-notice";
import { useSession } from "../../session/session-context";
import { colors, radii, spacing, typography } from "../../theme/tokens";

type NoticeCard = { icon: keyof typeof Ionicons.glyphMap; title: string; points: string[] };

const CARDS: NoticeCard[] = [
  {
    icon: "location-outline",
    title: "Shift-only location tracking",
    points: [
      "GPS is collected only while you have an active route or joint visit — never off-shift.",
      "Location verifies that you reached the doctor's clinic or chemist's shop (geofence check).",
      "Tracking stops automatically when your route ends.",
    ],
  },
  {
    icon: "lock-closed-outline",
    title: "Encrypted business records",
    points: [
      "Visit records, doctor and chemist interactions, and your route history are stored encrypted on this phone.",
      "They are sent only to Dravya's servers over a secure connection and are visible to your reporting managers.",
      "Screenshots are blocked and attempts on protected screens are logged.",
    ],
  },
  {
    icon: "shield-checkmark-outline",
    title: "Your rights under the DPDP Act 2023",
    points: [
      "Your data is used only for field-work verification and performance reporting.",
      "You may ask for access to, correction of, or erasure of your personal data through Dravya HR / Admin.",
      "You may raise a grievance with your organisation and, if unresolved, with the Data Protection Board of India.",
    ],
  },
];

export default function DpdpConsentScreen() {
  const { actions } = useSession();
  const [agreed, setAgreed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const accept = async () => {
    if (!agreed || saving) return;
    setSaving(true);
    setError(null);
    try {
      await actions.acceptDpdpNotice();
    } catch {
      setError("We couldn't save your acceptance. Please try again.");
      setSaving(false);
    }
  };

  return (
    <FormScreen
      footer={
        <>
          <Checkbox
            checked={agreed}
            onChange={setAgreed}
            disabled={saving}
            label="I have read and agree to the Dravya Privacy & Shift Location Notice"
          />
          <Button label="Accept & Continue" onPress={accept} disabled={!agreed} loading={saving} />
        </>
      }
    >
      <View style={styles.header}>
        <Text style={styles.title} accessibilityRole="header">
          Privacy & Shift Location Notice
        </Text>
        <Text style={styles.body}>
          Before you start, here is how Dravya handles your data under India&apos;s Digital Personal Data Protection
          Act, 2023.
        </Text>
      </View>

      {error ? <Banner tone="danger" message={error} /> : null}

      {CARDS.map((card) => (
        <View key={card.title} style={styles.card}>
          <View style={styles.cardHeader}>
            <Ionicons name={card.icon} size={26} color={colors.brand} />
            <Text style={styles.cardTitle}>{card.title}</Text>
          </View>
          {card.points.map((point) => (
            <View key={point} style={styles.point}>
              <Text style={styles.bullet}>•</Text>
              <Text style={styles.pointText}>{point}</Text>
            </View>
          ))}
        </View>
      ))}

      <Text style={styles.version}>Notice version {DPDP_EMPLOYEE_NOTICE_VERSION}</Text>
    </FormScreen>
  );
}

const styles = StyleSheet.create({
  header: { gap: spacing.xs, paddingTop: spacing.md },
  title: { ...typography.title, color: colors.text },
  body: { ...typography.body, color: colors.textMuted },
  card: {
    backgroundColor: colors.surface,
    borderRadius: radii.lg,
    borderWidth: 1,
    borderColor: colors.border,
    padding: spacing.md,
    gap: spacing.sm,
  },
  cardHeader: { flexDirection: "row", alignItems: "center", gap: spacing.sm },
  cardTitle: { ...typography.heading, color: colors.text, flex: 1 },
  point: { flexDirection: "row", gap: spacing.xs },
  bullet: { ...typography.body, color: colors.brand },
  pointText: { ...typography.body, color: colors.text, flex: 1 },
  version: { ...typography.caption, color: colors.textMuted, textAlign: "center" },
});

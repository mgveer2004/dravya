import Ionicons from "@expo/vector-icons/Ionicons";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { colors, fontScale, radii, shadows, spacing } from "../../../theme/tokens";
import type { DirectoryEntry, PairChemist } from "../entries";
import { microAreaLabel, type DirectoryChemist, type DirectoryDoctor } from "../models";
import { ChemistCornerBadge, PendingDot } from "./entity-badges";
import { EntityIconBadge } from "./entity-icons";
import { PairChemistZone } from "./pair-chemist-zone";

export type OpenProfile = (target: { type: "doctor" | "chemist"; id: string }) => void;

/** Accessibility label of the amber dot on a server row still waiting for approval. */
export const DEFAULT_APPROVAL_PENDING_LABEL = "Pending approval";

type CardProps = { entry: DirectoryEntry; onOpen: OpenProfile; approvalPendingLabel?: string };

/** Every Directory card shares this minimum height so the list scans as one even column at 360dp. */
export const CARD_MIN_HEIGHT = 96;

/** Dispatches to the three card shapes of the Directory. */
export function DirectoryCard({ entry, onOpen, approvalPendingLabel = DEFAULT_APPROVAL_PENDING_LABEL }: CardProps) {
  if (entry.type === "linked_pair") {
    return <LinkedPairCard doctor={entry.doctor} chemists={entry.chemists} onOpen={onOpen} approvalPendingLabel={approvalPendingLabel} />;
  }
  if (entry.type === "dispensing_doctor") return <DispensingDoctorCard doctor={entry.doctor} onOpen={onOpen} approvalPendingLabel={approvalPendingLabel} />;
  return <IndependentChemistCard chemist={entry.chemist} onOpen={onOpen} approvalPendingLabel={approvalPendingLabel} />;
}

const isUnsettled = (entity: DirectoryDoctor | DirectoryChemist) => entity.isPending || entity.localSync !== null;
const pendingLabel = (entity: DirectoryDoctor | DirectoryChemist, approval: string) => (entity.localSync ? "Pending sync" : approval);

function QuietTag({ label }: { label: string }) {
  return (
    <View style={styles.tag}>
      <Text style={styles.tagText} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
        {label}
      </Text>
    </View>
  );
}

/** Doctor zone: stethoscope badge row, name, specialty, Micro-Area. */
function DoctorBody({ doctor, tag, approvalPendingLabel }: { doctor: DirectoryDoctor; tag?: string; approvalPendingLabel: string }) {
  return (
    <View style={styles.body}>
      <View style={styles.header}>
        <EntityIconBadge kind="doctor" />
        <View style={styles.corner} pointerEvents="none">
          {isUnsettled(doctor) ? <PendingDot label={pendingLabel(doctor, approvalPendingLabel)} /> : null}
          {tag ? <QuietTag label={tag} /> : null}
        </View>
      </View>
      <Text style={styles.doctorName} numberOfLines={1}>
        {doctor.name}
      </Text>
      {doctor.specialty ? (
        <Text style={styles.specialty} numberOfLines={1}>
          {doctor.specialty}
        </Text>
      ) : null}
      <Text style={styles.place} numberOfLines={1}>
        {microAreaLabel(doctor)}
      </Text>
    </View>
  );
}

/**
 * Doctor with 1+ linked chemists: an even 50/50 split, a cool 1px hairline and a small gold connector on the seam. The
 * chemist half starts on the Primary chemist and cycles the rest in place (`+N` pill or a horizontal swipe).
 */
export function LinkedPairCard({
  doctor,
  chemists,
  onOpen,
  approvalPendingLabel = DEFAULT_APPROVAL_PENDING_LABEL,
}: {
  doctor: DirectoryDoctor;
  chemists: readonly PairChemist[];
  onOpen: OpenProfile;
  approvalPendingLabel?: string;
}) {
  return (
    <View style={styles.card}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Open doctor profile, ${doctor.name}`}
        onPress={() => onOpen({ type: "doctor", id: doctor.id })}
        style={({ pressed }) => [styles.zone, pressed && styles.pressed]}
      >
        <DoctorBody doctor={doctor} approvalPendingLabel={approvalPendingLabel} />
      </Pressable>

      <View style={styles.hairline} />

      <PairChemistZone chemists={chemists} onOpen={onOpen} approvalPendingLabel={approvalPendingLabel} />

      <View style={styles.seam} pointerEvents="none" accessible={false} importantForAccessibility="no-hide-descendants">
        <View style={styles.connector}>
          <Ionicons name="arrow-forward" size={11} color={colors.goldText} />
        </View>
      </View>
    </View>
  );
}

export function DispensingDoctorCard({
  doctor,
  onOpen,
  approvalPendingLabel = DEFAULT_APPROVAL_PENDING_LABEL,
}: {
  doctor: DirectoryDoctor;
  onOpen: OpenProfile;
  approvalPendingLabel?: string;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Open doctor profile, ${doctor.name}, dispensing`}
      onPress={() => onOpen({ type: "doctor", id: doctor.id })}
      style={({ pressed }) => [styles.card, pressed && styles.pressed]}
    >
      <View style={styles.zone}>
        <DoctorBody doctor={doctor} tag="Dispensing" approvalPendingLabel={approvalPendingLabel} />
      </View>
    </Pressable>
  );
}

export function IndependentChemistCard({
  chemist,
  onOpen,
  approvalPendingLabel = DEFAULT_APPROVAL_PENDING_LABEL,
}: {
  chemist: DirectoryChemist;
  onOpen: OpenProfile;
  approvalPendingLabel?: string;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Open chemist profile, ${chemist.name}, independent`}
      onPress={() => onOpen({ type: "chemist", id: chemist.id })}
      style={({ pressed }) => [styles.card, pressed && styles.pressed]}
    >
      <View style={styles.zone}>
        <View style={styles.body}>
          <View style={styles.header}>
            <EntityIconBadge kind="chemist" />
            <View style={styles.corner} pointerEvents="none">
              {isUnsettled(chemist) ? <PendingDot label={pendingLabel(chemist, approvalPendingLabel)} /> : null}
              <QuietTag label="Independent" />
              <ChemistCornerBadge status={chemist.customerStatus} />
            </View>
          </View>
          <Text style={styles.doctorName} numberOfLines={1}>
            {chemist.name}
          </Text>
          {chemist.ownerName ? (
            <Text style={styles.specialty} numberOfLines={1}>
              {chemist.ownerName}
            </Text>
          ) : null}
          <Text style={styles.place} numberOfLines={1}>
            {microAreaLabel(chemist)}
          </Text>
        </View>
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  card: {
    flexDirection: "row",
    alignItems: "stretch",
    minHeight: CARD_MIN_HEIGHT,
    backgroundColor: colors.surface,
    borderRadius: radii.lg,
    borderWidth: 1,
    borderColor: colors.border,
    overflow: "hidden",
    ...shadows.card,
  },
  zone: { flex: 1, minWidth: 0, paddingVertical: spacing.sm + 2, paddingHorizontal: spacing.sm },
  pressed: { backgroundColor: colors.surfaceTint },
  hairline: { width: 1, marginVertical: spacing.sm, backgroundColor: colors.hairlineCool },
  seam: { ...StyleSheet.absoluteFill, alignItems: "center", justifyContent: "center" },
  connector: {
    width: 20,
    height: 20,
    borderRadius: 10,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.goldBadge,
    borderWidth: 1,
    borderColor: colors.goldBorder,
  },
  body: { gap: spacing.xxs },
  header: { flexDirection: "row", alignItems: "center", gap: 6, minHeight: 24 },
  corner: { marginLeft: "auto", flexShrink: 1, flexDirection: "row", alignItems: "center", gap: 6 },
  tag: { flexShrink: 1, paddingHorizontal: 8, paddingVertical: 2, borderRadius: radii.pill, backgroundColor: colors.surfaceMuted },
  tagText: { fontSize: 11, lineHeight: 14, fontWeight: "500", color: colors.textSecondary },
  doctorName: { fontSize: 15, lineHeight: 20, fontWeight: "600", color: colors.text, marginTop: 2 },
  specialty: { fontSize: 12, lineHeight: 16, color: colors.textSecondary },
  place: { fontSize: 12, lineHeight: 16, color: colors.textMuted },
});

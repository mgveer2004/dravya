import { useRouter } from "expo-router";
import { ActivityIndicator, StyleSheet, Text, View } from "react-native";
import { Banner } from "../../../components/banner";
import { Button } from "../../../components/button";
import { PageScreen } from "../../../components/page-screen";
import { useToast } from "../../../components/toast";
import { colors, spacing, typography } from "../../../theme/tokens";
import type { SubmitNotice } from "../submit-entity";
import { useDirectoryData, useTerritoryTree } from "../use-directory-data";
import { AddChemistForm } from "./add-chemist-form";
import { AddDoctorForm } from "./add-doctor-form";

type Mode = "doctor" | "chemist";

const TITLES: Record<Mode, string> = { doctor: "Add Doctor", chemist: "Add Chemist" };

/** Full-page `+ Add` screen for one entity type (chosen from the `+ Add` popover). Its form auto-saves a local draft. */
export function AddEntityScreen({ mode }: { mode: Mode }) {
  const router = useRouter();
  const toast = useToast();
  const { tree, isLoading, error, refetch } = useTerritoryTree();
  const { doctors, chemists } = useDirectoryData();

  const done = (notice: SubmitNotice) => {
    toast.show(notice.message, notice.tone);
    router.replace("/(mr)/directory");
  };

  return (
    <PageScreen title={TITLES[mode]} subtitle="New entries are reviewed by your ASM before they can be visited." showBack>
      {tree === null && isLoading ? (
        <View style={styles.center}>
          <ActivityIndicator color={colors.goldText} />
          <Text style={styles.centerText}>Loading your territory…</Text>
        </View>
      ) : null}

      {tree === null && !isLoading ? (
        <View style={styles.center}>
          <Banner tone="danger" message={error ? "We couldn't load your territory. Check your connection and try again." : "You have no Area assigned yet, so entries cannot be added."} />
          <Button label="Try again" variant="secondary" onPress={refetch} />
        </View>
      ) : null}

      {tree !== null ? (
        <>
          {mode === "doctor" ? (
            <AddDoctorForm tree={tree} doctors={doctors} chemists={chemists} onSubmitted={done} />
          ) : (
            <AddChemistForm tree={tree} doctors={doctors} chemists={chemists} onSubmitted={done} />
          )}
        </>
      ) : null}
    </PageScreen>
  );
}

const styles = StyleSheet.create({
  center: { alignItems: "center", gap: spacing.sm, paddingVertical: spacing.xl },
  centerText: { ...typography.body, color: colors.textSecondary },
});

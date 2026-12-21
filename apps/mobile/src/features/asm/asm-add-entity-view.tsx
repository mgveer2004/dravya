import { useMemo } from "react";
import { ActivityIndicator, StyleSheet, Text, View } from "react-native";
import { Banner } from "../../components/banner";
import { Button } from "../../components/button";
import { PageScreen } from "../../components/page-screen";
import { useToast } from "../../components/toast";
import { useGuardedBack } from "../../hooks/use-guarded-navigate";
import { colors, spacing, typography } from "../../theme/tokens";
import { AddChemistForm } from "../directory/components/add-chemist-form";
import { AddDoctorForm } from "../directory/components/add-doctor-form";
import type { SubmitNotice } from "../directory/submit-entity";
import { useDirectoryData } from "../directory/use-directory-data";
import { ASM_DIRECTORY_COPY, asmApprovalCopy, resolveAsmBackFallback } from "./asm-directory";
import { useAsmTerritoryTree } from "./use-asm-directory";

type Mode = "doctor" | "chemist";

const TITLES: Record<Mode, string> = { doctor: "Add Doctor", chemist: "Add Chemist" };

/**
 * ASM `+ Add` screen: the shared Add Doctor / Add Chemist form (validation, live GPS pin, duplicate warning, 200 m
 * links, Join Existing Hospital, online-first submit with the offline outbox) on the ASM's own zones, with RBM
 * approval copy. Done and Back both land on the ASM Directory, where the entry shows under My Pending.
 */
export function AsmAddEntityView({ mode }: { mode: Mode }) {
  const toast = useToast();
  const backFallback = resolveAsmBackFallback();
  const backToDirectory = useGuardedBack(backFallback);
  const { tree, noAreas, isLoading, refetch } = useAsmTerritoryTree();
  const { doctors, chemists } = useDirectoryData();
  const approvalCopy = useMemo(() => asmApprovalCopy(mode), [mode]);

  const done = (notice: SubmitNotice) => {
    toast.show(notice.message, notice.tone);
    backToDirectory();
  };

  return (
    <PageScreen title={TITLES[mode]} subtitle={ASM_DIRECTORY_COPY.addSubtitle} showBack backFallback={backFallback}>
      {tree === null && isLoading ? (
        <View style={styles.center}>
          <ActivityIndicator color={colors.goldText} />
          <Text style={styles.centerText}>Loading your territory…</Text>
        </View>
      ) : null}

      {tree === null && !isLoading ? (
        <View style={styles.center}>
          <Banner
            tone={noAreas ? "info" : "danger"}
            message={noAreas ? "Your zones have no Area yet, so entries cannot be added." : "We couldn't load your territory. Check your connection and try again."}
          />
          <Button label="Try again" variant="secondary" onPress={refetch} />
        </View>
      ) : null}

      {tree !== null ? (
        mode === "doctor" ? (
          <AddDoctorForm tree={tree} doctors={doctors} chemists={chemists} onSubmitted={done} approvalCopy={approvalCopy} />
        ) : (
          <AddChemistForm tree={tree} doctors={doctors} chemists={chemists} onSubmitted={done} approvalCopy={approvalCopy} />
        )
      ) : null}
    </PageScreen>
  );
}

const styles = StyleSheet.create({
  center: { alignItems: "center", gap: spacing.sm, paddingVertical: spacing.xl },
  centerText: { ...typography.body, color: colors.textSecondary },
});

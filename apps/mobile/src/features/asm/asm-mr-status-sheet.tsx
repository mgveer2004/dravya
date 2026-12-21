import Ionicons from "@expo/vector-icons/Ionicons";
import type { UserStatus } from "@dravya/shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { StyleSheet, View } from "react-native";
import type { AsmMrStatus } from "../../api/endpoints";
import { PressableScale } from "../../components/pressable-scale";
import { SheetModal } from "../../components/sheet-modal";
import { useToast } from "../../components/toast";
import { endpoints } from "../../services/runtime";
import { colors, spacing, touchTarget } from "../../theme/tokens";
import { MR_PROFILE_QUERY_KEY } from "./asm-mr-profile";
import { SheetAction, SheetConfirm } from "./asm-sheet-action";
import {
  describeMrStatusError,
  mrStatusAction,
  reactivateConfirmMessage,
  statusChangedToast,
  SUSPEND_CONFIRM_POINTS,
  type MrStatusAction,
} from "./asm-territories";

const NEXT_STATUS: Record<MrStatusAction, AsmMrStatus> = { SUSPEND: "SUSPENDED", REACTIVATE: "ACTIVE" };

type AsmMrStatusSheetProps = {
  visible: boolean;
  mrId: string;
  mrName: string;
  status: UserStatus;
  onClose: () => void;
  /** Close the sheet and open Territory & Handovers. */
  onManageTerritory: () => void;
  /** Refresh ASM Home + territory after a status change. */
  onChanged: () => Promise<void>;
};

/** MR Profile `•••` sheet: Manage Territory, then Suspend (active MR) or Reactivate (suspended MR), each confirmed. */
export function AsmMrStatusSheet({ visible, onClose, ...rest }: AsmMrStatusSheetProps) {
  const [busy, setBusy] = useState(false);
  const close = () => (busy ? undefined : onClose());
  return (
    <SheetModal
      visible={visible}
      title="Manage MR"
      onClose={close}
      headerRight={
        <PressableScale accessibilityLabel="Close manage MR" onPress={close} hitSlop={4} style={styles.close}>
          <Ionicons name="close" size={22} color={colors.text} />
        </PressableScale>
      }
    >
      {visible ? <StatusFlow {...rest} onClose={onClose} onBusyChange={setBusy} /> : null}
    </SheetModal>
  );
}

function StatusFlow({
  mrId,
  mrName,
  status,
  onClose,
  onManageTerritory,
  onChanged,
  onBusyChange,
}: Omit<AsmMrStatusSheetProps, "visible"> & { onBusyChange: (busy: boolean) => void }) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const [confirming, setConfirming] = useState(false);
  const action = mrStatusAction(status);

  const update = useMutation({
    mutationFn: (next: MrStatusAction) => endpoints.updateMrStatus(mrId, NEXT_STATUS[next]),
    onMutate: () => onBusyChange(true),
    onSettled: () => onBusyChange(false),
    onSuccess: async (_user, next) => {
      toast.show(statusChangedToast(next, mrName), "info");
      onClose();
      await Promise.allSettled([queryClient.invalidateQueries({ queryKey: [MR_PROFILE_QUERY_KEY, mrId] }), onChanged()]);
    },
    onError: (err) => {
      if (describeMrStatusError(err).refresh) void queryClient.invalidateQueries({ queryKey: [MR_PROFILE_QUERY_KEY, mrId] });
    },
  });
  const error = update.error ? describeMrStatusError(update.error).message : null;

  if (confirming && action) {
    const suspend = action === "SUSPEND";
    return (
      <SheetConfirm
        message={suspend ? `Suspend ${mrName}?` : reactivateConfirmMessage(mrName)}
        points={suspend ? SUSPEND_CONFIRM_POINTS : undefined}
        confirmLabel={suspend ? "Suspend MR" : "Reactivate MR"}
        tone={suspend ? "danger" : "default"}
        busy={update.isPending}
        error={error}
        onCancel={() => {
          update.reset();
          setConfirming(false);
        }}
        onConfirm={() => update.mutate(action)}
      />
    );
  }

  return (
    <View style={styles.menu}>
      <SheetAction icon="map-outline" label="Manage Territory" description="Assign, swap or free up Areas in Territory & Handovers" onPress={onManageTerritory} />
      {action === "SUSPEND" ? (
        <SheetAction icon="pause-circle-outline" label="Suspend MR" description="Pause login access right away" tone="danger" onPress={() => setConfirming(true)} />
      ) : null}
      {action === "REACTIVATE" ? (
        <SheetAction icon="play-circle-outline" label="Reactivate MR" description="Restore login access" onPress={() => setConfirming(true)} />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  close: { width: touchTarget.min, height: touchTarget.min, alignItems: "center", justifyContent: "center", marginRight: -spacing.xs },
  menu: { gap: spacing.xs, paddingBottom: spacing.xxs },
});

import Ionicons from "@expo/vector-icons/Ionicons";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { SheetModal } from "../../../components/sheet-modal";
import { colors, fontScale, spacing, touchTarget, typography } from "../../../theme/tokens";
import type { RecapSheetState } from "../recap-loader";
import { buildRecapCard, emptyRecapMessage } from "../screen-model";
import { ActivityStateCard } from "./activity-state-card";
import { EntityTypePill } from "./entity-type-pill";
import { RecapCard } from "./recap-card";

type VisitRecapSheetProps = {
  state: RecapSheetState;
  onClose: () => void;
  onRetry: () => void;
  onOlder: () => void;
  onNewer: () => void;
};

/** The last (up to 8) visits of one doctor / chemist, one card at a time. */
export function VisitRecapSheet({ state, onClose, onRetry, onOlder, onNewer }: VisitRecapSheetProps) {
  const target = state.target;
  const card = state.status === "ready" && state.list ? buildRecapCard(state.list, state.index) : null;
  const microArea = state.list?.microAreaName ?? target?.microAreaName ?? null;

  return (
    <SheetModal
      visible={target !== null}
      title="Visit History"
      onClose={onClose}
      expand
      headerRight={
        <Pressable accessibilityRole="button" accessibilityLabel="Close visit history" onPress={onClose} style={styles.close}>
          <Ionicons name="close" size={22} color={colors.textSecondary} />
        </Pressable>
      }
    >
      {target ? (
        <View style={styles.entity}>
          <Text style={styles.name} accessibilityRole="header" maxFontSizeMultiplier={fontScale.header}>
            {state.list?.entityName ?? target.name}
          </Text>
          <View style={styles.metaRow}>
            <EntityTypePill kind={target.kind} />
            {microArea ? (
              <Text style={styles.microArea} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
                {microArea}
              </Text>
            ) : null}
          </View>
        </View>
      ) : null}
      <ScrollView style={styles.scroll} contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
        {state.status === "loading" ? <ActivityStateCard kind="loading" message="Loading the last 8 visits…" /> : null}
        {state.status === "error" && state.message ? <ActivityStateCard kind="error" message={state.message} onRetry={onRetry} /> : null}
        {state.status === "ready" && !card && target ? <ActivityStateCard kind="empty" title="No visits yet" message={emptyRecapMessage(target.kind)} /> : null}
        {card ? <RecapCard card={card} onOlder={onOlder} onNewer={onNewer} /> : null}
      </ScrollView>
    </SheetModal>
  );
}

const styles = StyleSheet.create({
  close: { width: touchTarget.min, height: touchTarget.min, alignItems: "center", justifyContent: "center", marginRight: -spacing.xs },
  entity: { gap: spacing.xxs },
  name: { ...typography.heading, color: colors.text },
  metaRow: { flexDirection: "row", alignItems: "center", gap: spacing.xs },
  microArea: { ...typography.caption, color: colors.textSecondary, flexShrink: 1, minWidth: 0 },
  scroll: { flexGrow: 0, flexShrink: 1 },
  content: { gap: spacing.sm, paddingBottom: spacing.xs },
});

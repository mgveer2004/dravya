import Ionicons from "@expo/vector-icons/Ionicons";
import { Linking, StyleSheet, Text, View } from "react-native";
import { Button } from "../../../components/button";
import { colors, spacing, typography } from "../../../theme/tokens";
import { TRACKER_COPY } from "../view-models";
import { PopupModal } from "./popup-modal";

type Props = { visible: boolean; onCancel: () => void };

/** Strict location gate (Master Guide §13): Open Settings or Cancel. There is no manual bypass. */
export function LocationRequiredModal({ visible, onCancel }: Props) {
  return (
    <PopupModal visible={visible} title="Location access required" onRequestClose={onCancel}>
      <View style={styles.body}>
        <Ionicons name="location-outline" size={24} color={colors.status.error.fg} />
        <Text style={styles.message}>{TRACKER_COPY.locationRequired}</Text>
      </View>
      <View style={styles.actions}>
        <Button label="Cancel" variant="tint" onPress={onCancel} containerStyle={styles.flex} />
        <Button label="Open Settings" variant="field" onPress={() => void Linking.openSettings()} containerStyle={styles.flex} />
      </View>
    </PopupModal>
  );
}

const styles = StyleSheet.create({
  body: { flexDirection: "row", gap: spacing.sm, alignItems: "flex-start" },
  message: { ...typography.body, color: colors.text, flex: 1 },
  actions: { flexDirection: "row", gap: spacing.sm },
  flex: { flex: 1 },
});

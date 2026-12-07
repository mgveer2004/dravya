import Ionicons from "@expo/vector-icons/Ionicons";
import { StyleSheet, Text, View } from "react-native";
import { Button } from "../../components/button";
import { FormScreen } from "../../components/form-screen";
import { sessionStore } from "../../services/runtime";
import { SIGNED_OUT_STATE } from "../../session/session-store";
import { colors, radii, spacing, typography } from "../../theme/tokens";

export default function WebOnlyRoleScreen() {
  return (
    <FormScreen footer={<Button label="Back to Login" onPress={() => sessionStore.set({ ...SIGNED_OUT_STATE })} />}>
      <View style={styles.center}>
        <View style={styles.iconCircle}>
          <Ionicons name="desktop-outline" size={48} color={colors.brand} />
        </View>
        <Text style={styles.title} accessibilityRole="header">
          Please use the Dravya Web Dashboard
        </Text>
        <Text style={styles.body}>
          The Dravya mobile app is only for Medical Representatives and Area Sales Managers doing field work.
        </Text>
        <Text style={styles.body}>
          Your role is managed from the Web Dashboard on a computer. For your security, this phone&apos;s Dravya session
          has been signed out and cleared.
        </Text>
      </View>
    </FormScreen>
  );
}

const styles = StyleSheet.create({
  center: { flex: 1, alignItems: "center", justifyContent: "center", gap: spacing.md, paddingVertical: spacing.xl },
  iconCircle: {
    width: 96,
    height: 96,
    borderRadius: radii.pill,
    backgroundColor: colors.brandTint,
    alignItems: "center",
    justifyContent: "center",
  },
  title: { ...typography.title, color: colors.text, textAlign: "center" },
  body: { ...typography.body, color: colors.textMuted, textAlign: "center" },
});

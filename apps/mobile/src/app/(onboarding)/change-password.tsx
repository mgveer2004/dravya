import Ionicons from "@expo/vector-icons/Ionicons";
import { ChangePasswordRequestSchema, PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from "@dravya/shared";
import { useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { AccountSuspendedError, ApiError, NetworkError, SessionExpiredError } from "../../api/errors";
import { Banner } from "../../components/banner";
import { Button } from "../../components/button";
import { FormScreen } from "../../components/form-screen";
import { TextField } from "../../components/text-field";
import { useSession } from "../../session/session-context";
import { colors, spacing, typography } from "../../theme/tokens";

/** Mirrors NewPasswordSchema + ChangePasswordRequestSchema in @dravya/shared (the server enforces the same rules). */
function requirementsFor(current: string, next: string, confirm: string) {
  return [
    { label: `At least ${PASSWORD_MIN_LENGTH} characters`, met: next.length >= PASSWORD_MIN_LENGTH && next.length <= PASSWORD_MAX_LENGTH },
    { label: "Contains a letter (A–Z)", met: /[A-Za-z]/.test(next) },
    { label: "Contains a number (0–9)", met: /[0-9]/.test(next) },
    { label: "Different from your temporary password", met: next.length > 0 && next !== current },
    { label: "New passwords match", met: confirm.length > 0 && next === confirm },
  ];
}

function errorFor(err: unknown): string {
  if (err instanceof NetworkError) return "No internet connection. Connect and try again.";
  if (err instanceof AccountSuspendedError || err instanceof SessionExpiredError) return "Your session ended. Please sign in again.";
  if (err instanceof ApiError) {
    if (err.code === "INVALID_CURRENT_PASSWORD") return "The temporary password is incorrect.";
    if (err.code === "PASSWORD_CHANGED_CONCURRENTLY") return "Your password was changed on another device. Please sign in again.";
    if (err.status === 429) return "Too many attempts. Please wait a few minutes and try again.";
    if (err.code === "VALIDATION_ERROR") return "The new password does not meet the requirements.";
  }
  return "We couldn't update your password. Please try again.";
}

export default function ChangePasswordScreen() {
  const { actions } = useSession();
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const requirements = requirementsFor(current, next, confirm);
  const valid =
    current.length > 0 &&
    requirements.every((r) => r.met) &&
    ChangePasswordRequestSchema.safeParse({ current_password: current, new_password: next }).success;

  const submit = async () => {
    if (!valid || submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      await actions.changePassword(current, next);
    } catch (err) {
      setError(errorFor(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <FormScreen
      footer={
        <>
          <Button label="Update Password" onPress={submit} disabled={!valid} loading={submitting} />
          <Button label="Sign out" variant="link" onPress={() => void actions.logout()} disabled={submitting} />
        </>
      }
    >
      <View style={styles.header}>
        <Text style={styles.title} accessibilityRole="header">
          Set your new password
        </Text>
        <Text style={styles.body}>You signed in with a temporary password. Choose a new one to continue.</Text>
      </View>

      {error ? <Banner tone="danger" message={error} /> : null}

      <TextField
        label="Temporary Password"
        password
        value={current}
        onChangeText={setCurrent}
        autoCapitalize="none"
        textContentType="password"
        autoComplete="current-password"
        maxLength={PASSWORD_MAX_LENGTH}
        editable={!submitting}
      />
      <TextField
        label="New Password"
        password
        value={next}
        onChangeText={setNext}
        autoCapitalize="none"
        textContentType="newPassword"
        autoComplete="new-password"
        maxLength={PASSWORD_MAX_LENGTH}
        editable={!submitting}
      />
      <TextField
        label="Confirm New Password"
        password
        value={confirm}
        onChangeText={setConfirm}
        autoCapitalize="none"
        textContentType="newPassword"
        autoComplete="new-password"
        maxLength={PASSWORD_MAX_LENGTH}
        editable={!submitting}
        onSubmitEditing={submit}
      />

      <View style={styles.checklist} accessibilityLabel="Password requirements">
        {requirements.map((r) => (
          <View key={r.label} style={styles.requirement} accessibilityState={{ checked: r.met }}>
            <Ionicons
              name={r.met ? "checkmark-circle" : "ellipse-outline"}
              size={22}
              color={r.met ? colors.success : colors.textMuted}
            />
            <Text style={[styles.requirementText, r.met && styles.requirementMet]}>{r.label}</Text>
          </View>
        ))}
      </View>
    </FormScreen>
  );
}

const styles = StyleSheet.create({
  header: { gap: spacing.xs, paddingTop: spacing.md },
  title: { ...typography.title, color: colors.text },
  body: { ...typography.body, color: colors.textMuted },
  checklist: { gap: spacing.xs },
  requirement: { flexDirection: "row", alignItems: "center", gap: spacing.xs },
  requirementText: { ...typography.body, color: colors.textMuted },
  requirementMet: { color: colors.success, fontWeight: "600" },
});

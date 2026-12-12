import Ionicons from "@expo/vector-icons/Ionicons";
import { ChangePasswordRequestSchema, PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from "@dravya/shared";
import { useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { AccountSuspendedError, ApiError, NetworkError, SessionExpiredError } from "../../api/errors";
import { AuthCard, AuthScreen } from "../../components/auth-screen";
import { Banner } from "../../components/banner";
import { Button } from "../../components/button";
import { TextField } from "../../components/text-field";
import { useSession } from "../../session/session-context";
import { colors, radii, spacing, typography } from "../../theme/tokens";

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
    <AuthScreen footnote="Dravya Healthcare • Internal Field Management System">
      <AuthCard
        eyebrow="SET YOUR NEW PASSWORD"
        subtitle="You signed in with a temporary password. Choose a new one to continue."
      >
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
                size={20}
                color={r.met ? colors.status.success.fg : colors.textMuted}
              />
              <Text style={[styles.requirementText, r.met && styles.requirementMet]}>{r.label}</Text>
            </View>
          ))}
        </View>

        <Button label="Update Password" trailingIcon="arrow-forward" onPress={submit} disabled={!valid} loading={submitting} />
        <Button label="Sign out" variant="link" onPress={() => void actions.logout()} disabled={submitting} />
      </AuthCard>
    </AuthScreen>
  );
}

const styles = StyleSheet.create({
  checklist: {
    gap: spacing.xs,
    padding: spacing.sm,
    borderRadius: radii.md,
    backgroundColor: colors.surfaceTint,
  },
  requirement: { flexDirection: "row", alignItems: "center", gap: spacing.xs },
  requirementText: { ...typography.caption, color: colors.textSecondary, flex: 1 },
  requirementMet: { color: colors.status.success.fg, fontWeight: "600" },
});

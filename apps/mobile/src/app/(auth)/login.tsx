import { useEffect, useRef, useState } from "react";
import { Modal, StyleSheet, Text, View, type TextInputInstance } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { AccountSuspendedError, ApiError, NetworkError, ResponseContractError, SessionExpiredError } from "../../api/errors";
import { AuthCard, AuthScreen } from "../../components/auth-screen";
import { Banner } from "../../components/banner";
import { Button } from "../../components/button";
import { Checkbox } from "../../components/checkbox";
import { TextField } from "../../components/text-field";
import { apiConfig, vault } from "../../services/runtime";
import { useSession } from "../../session/session-context";
import type { LoginBanner } from "../../session/session-store";
import { colors, radii, shadows, spacing, typography } from "../../theme/tokens";

type BannerContent = { tone: "danger" | "warning" | "info"; title: string; message: string };

const SESSION_BANNERS: Record<LoginBanner, BannerContent> = {
  ACCOUNT_SUSPENDED: {
    tone: "danger",
    title: "Account suspended",
    message: "Your account has been suspended and this device's Dravya data has been cleared. Contact your reporting manager.",
  },
  ACCOUNT_EXITED: {
    tone: "danger",
    title: "Account deactivated",
    message: "This account is no longer active and this device's Dravya data has been cleared.",
  },
  SESSION_EXPIRED: {
    tone: "warning",
    title: "Session expired",
    message: "Please sign in again. Records saved on this phone will sync after you sign in.",
  },
  SIGNED_OUT: { tone: "info", title: "Signed out", message: "You have been signed out of Dravya on this device." },
  OFFLINE_NO_CACHE: {
    tone: "warning",
    title: "No internet connection",
    message: "Connect to mobile data or Wi-Fi and sign in to continue.",
  },
};

function loginErrorFor(err: unknown): BannerContent {
  if (err instanceof NetworkError) {
    return { tone: "warning", title: "No internet connection", message: "Check your mobile data or Wi-Fi and try again." };
  }
  if (err instanceof AccountSuspendedError) return SESSION_BANNERS[err.code === "USER_EXITED" ? "ACCOUNT_EXITED" : "ACCOUNT_SUSPENDED"];
  if (err instanceof SessionExpiredError) return SESSION_BANNERS.SESSION_EXPIRED;
  if (err instanceof ApiError) {
    if (err.code === "INVALID_CREDENTIALS" || err.code === "VALIDATION_ERROR") {
      return { tone: "danger", title: "Sign-in failed", message: "The email / employee code or password is incorrect." };
    }
    if (err.status === 429) {
      return { tone: "warning", title: "Too many attempts", message: "Please wait 15 minutes before trying again." };
    }
  }
  if (err instanceof ResponseContractError) {
    return { tone: "danger", title: "Update required", message: "This version of Dravya is out of date. Please update the app." };
  }
  return { tone: "danger", title: "Something went wrong", message: "We couldn't sign you in. Please try again in a moment." };
}

export default function LoginScreen() {
  const { state, actions } = useSession();
  const [identifier, setIdentifier] = useState("");
  const [password, setPassword] = useState("");
  const [rememberMe, setRememberMe] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<BannerContent | null>(null);
  const [forgotOpen, setForgotOpen] = useState(false);
  const passwordRef = useRef<TextInputInstance>(null);

  useEffect(() => {
    let cancelled = false;
    vault
      .getRememberedEmail()
      .then((remembered) => {
        if (cancelled || !remembered) return;
        setIdentifier((current) => current || remembered);
        setRememberMe(true);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  const canSubmit = identifier.trim().length >= 3 && password.length > 0 && !submitting && !apiConfig.configError;

  const submit = async () => {
    if (!canSubmit) return;
    setSubmitting(true);
    setError(null);
    try {
      await actions.login(identifier.trim(), password, rememberMe);
    } catch (err) {
      setError(loginErrorFor(err));
      setPassword("");
    } finally {
      setSubmitting(false);
    }
  };

  const sessionBanner = !error && state.banner ? SESSION_BANNERS[state.banner] : null;

  return (
    <AuthScreen footnote="Dravya Healthcare • Internal Field Management System">
      <AuthCard>
        {apiConfig.configError ? (
          <Banner tone="danger" title="App configuration error" message="This build has no valid server address. Contact Dravya support." />
        ) : null}
        {error ? <Banner tone={error.tone} title={error.title} message={error.message} /> : null}
        {sessionBanner ? <Banner tone={sessionBanner.tone} title={sessionBanner.title} message={sessionBanner.message} /> : null}

        <View style={styles.form}>
        <TextField
          label="Employee Code or Work Email"
          value={identifier}
          onChangeText={setIdentifier}
          autoCapitalize="none"
          autoComplete="username"
          keyboardType="email-address"
          textContentType="username"
          returnKeyType="next"
          placeholder="EMP-0000 or name@company.com"
          editable={!submitting}
          onSubmitEditing={() => passwordRef.current?.focus()}
          maxLength={254}
        />
        <TextField
          ref={passwordRef}
          label="Password"
          password
          value={password}
          onChangeText={setPassword}
          autoCapitalize="none"
          autoComplete="current-password"
          textContentType="password"
          returnKeyType="go"
          editable={!submitting}
          onSubmitEditing={submit}
          maxLength={128}
        />
        <Checkbox checked={rememberMe} onChange={setRememberMe} label="Remember me" disabled={submitting} />
        <Button
          label={submitting ? "Signing in…" : "Sign In"}
          trailingIcon={submitting ? undefined : "arrow-forward"}
          onPress={submit}
          disabled={!canSubmit}
          loading={submitting}
        />
        <Button label="Forgot password?" variant="link" onPress={() => setForgotOpen(true)} disabled={submitting} />
        </View>
      </AuthCard>

      <ForgotPasswordModal visible={forgotOpen} onClose={() => setForgotOpen(false)} />
    </AuthScreen>
  );
}

/**
 * apps/api has no self-service reset endpoint: temporary passwords are issued by the user's manager when the
 * account is created (POST /api/users), and the user must change it on first sign-in.
 */
function ForgotPasswordModal({ visible, onClose }: { visible: boolean; onClose: () => void }) {
  return (
    <Modal visible={visible} animationType="slide" transparent onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <SafeAreaView edges={["bottom"]} style={styles.sheet}>
          <Text style={styles.sheetTitle} accessibilityRole="header">
            Forgot your password?
          </Text>
          <Text style={styles.sheetBody}>
            For security, Dravya passwords can only be reset by your organisation.
          </Text>
          <View style={styles.steps}>
            <Text style={styles.step}>1. Contact your reporting manager (ASM for MRs, RBM for ASMs) or the Dravya Admin.</Text>
            <Text style={styles.step}>2. Ask them to issue you a temporary password.</Text>
            <Text style={styles.step}>3. Sign in with it — Dravya will ask you to set a new password right away.</Text>
          </View>
          <Button label="Got it" onPress={onClose} />
        </SafeAreaView>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  form: { gap: spacing.md },
  backdrop: { flex: 1, justifyContent: "flex-end", backgroundColor: colors.scrim },
  sheet: {
    backgroundColor: colors.surface,
    borderTopLeftRadius: radii.xl,
    borderTopRightRadius: radii.xl,
    padding: spacing.lg,
    gap: spacing.md,
    ...shadows.modal,
  },
  sheetTitle: { ...typography.title, color: colors.text },
  sheetBody: { ...typography.body, color: colors.textSecondary },
  steps: { gap: spacing.xs },
  step: { ...typography.body, color: colors.text },
});

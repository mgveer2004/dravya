import { useEffect, useReducer, useState } from "react";
import { Animated, Easing, ScrollView, StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { AmbientGoldCanvas } from "../../components/ambient-gold-canvas";
import { Banner } from "../../components/banner";
import { Button } from "../../components/button";
import { Checkbox } from "../../components/checkbox";
import { DravyaLogo } from "../../components/dravya-logo";
import { colors, fontScale, radii, shadows, spacing, typography, motion } from "../../theme/tokens";
import { canAgree, consentReducer, INITIAL_CONSENT_STATE } from "./consent-state";
import { TermsReader } from "./terms-reader";
import { ACKNOWLEDGMENT_BULLETS, ACKNOWLEDGMENT_LEAD, CONSENT_CHECKBOX_LABEL, TERMS_VERSION_LABEL } from "./termsContent";

type TermsConsentModalProps = {
  /** Persists the acceptance (existing DPDP/consent logic). Rejecting shows an inline error and allows a retry. */
  onAccept: () => Promise<void>;
  onDecline: () => void;
};

/**
 * Compact "Terms & Location Consent" popup floating over the ambient canvas and a dimmed scrim. Tapping
 * "Read full Terms & Conditions" swaps the card to the full reader without losing the checkbox state.
 */
export function TermsConsentModal({ onAccept, onDecline }: TermsConsentModalProps) {
  const [state, dispatch] = useReducer(consentReducer, INITIAL_CONSENT_STATE);
  const [fade] = useState(() => new Animated.Value(0));

  useEffect(() => {
    fade.setValue(0);
    Animated.timing(fade, { toValue: 1, duration: motion.modal, easing: Easing.out(Easing.cubic), useNativeDriver: true }).start();
  }, [fade, state.view]);

  const agree = async () => {
    if (!canAgree(state)) return;
    dispatch({ type: "SAVE_STARTED" });
    try {
      await onAccept();
    } catch {
      dispatch({ type: "SAVE_FAILED", message: "We couldn't save your acceptance. Please try again." });
    }
  };

  const reading = state.view === "reader";
  const scale = fade.interpolate({ inputRange: [0, 1], outputRange: [0.98, 1] });

  return (
    <AmbientGoldCanvas>
      <View style={styles.scrim} pointerEvents="none" />
      <SafeAreaView style={styles.center} edges={["top", "bottom", "left", "right"]}>
        <Animated.View
          accessibilityViewIsModal
          style={[styles.card, reading ? styles.cardReader : styles.cardCompact, { opacity: fade, transform: [{ scale }] }]}
        >
          {reading ? (
            <TermsReader onClose={() => dispatch({ type: "CLOSE_READER" })} />
          ) : (
            <>
              <View style={styles.header}>
                <DravyaLogo size={36} />
                <View style={styles.titleBlock}>
                  <Text style={styles.brand} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
                    DRAVYA HEALTHCARE
                  </Text>
                  <Text style={styles.title} numberOfLines={1} maxFontSizeMultiplier={fontScale.header} accessibilityRole="header">
                    Terms &amp; Location Consent
                  </Text>
                </View>
                <View style={styles.versionPill}>
                  <Text style={styles.versionText} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
                    {TERMS_VERSION_LABEL}
                  </Text>
                </View>
              </View>

              <ScrollView style={styles.body} contentContainerStyle={styles.bodyContent} showsVerticalScrollIndicator={false}>
                <Text style={styles.lead}>{ACKNOWLEDGMENT_LEAD}</Text>
                {ACKNOWLEDGMENT_BULLETS.map((bullet) => (
                  <View key={bullet} style={styles.bulletRow}>
                    <View style={styles.dot} />
                    <Text style={styles.bulletText}>{bullet}</Text>
                  </View>
                ))}
                <Button
                  label="Read full Terms & Conditions →"
                  variant="link"
                  onPress={() => dispatch({ type: "OPEN_READER" })}
                  disabled={state.saving}
                  containerStyle={styles.linkContainer}
                />
                <Checkbox
                  checked={state.checked}
                  onChange={(checked) => dispatch({ type: "TOGGLE_CHECKED", checked })}
                  disabled={state.saving}
                  label={CONSENT_CHECKBOX_LABEL}
                />
                {state.error ? <Banner tone="danger" message={state.error} /> : null}
              </ScrollView>

              <View style={styles.footer}>
                <Button label="Decline" variant="secondary" onPress={onDecline} disabled={state.saving} containerStyle={styles.declineSlot} />
                <Button
                  label="I Agree"
                  onPress={agree}
                  disabled={!canAgree(state)}
                  loading={state.saving}
                  containerStyle={styles.agreeSlot}
                />
              </View>
            </>
          )}
        </Animated.View>
      </SafeAreaView>
    </AmbientGoldCanvas>
  );
}

const styles = StyleSheet.create({
  scrim: { ...StyleSheet.absoluteFill, backgroundColor: colors.scrim },
  center: { flex: 1, alignItems: "center", justifyContent: "center" },
  card: {
    width: "92%",
    maxWidth: 480,
    padding: spacing.screen,
    borderRadius: radii.xl,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.borderModal,
    ...shadows.modal,
  },
  cardCompact: { maxHeight: "86%", gap: spacing.sm },
  cardReader: { height: "86%" },
  header: { flexDirection: "row", alignItems: "center", gap: spacing.xs },
  titleBlock: { flex: 1, minWidth: 0 },
  brand: { ...typography.micro, color: colors.goldText, letterSpacing: 0.8, fontWeight: "700" },
  title: { ...typography.heading, color: colors.text, flexShrink: 1 },
  versionPill: {
    marginLeft: "auto",
    paddingHorizontal: spacing.xs,
    height: 24,
    justifyContent: "center",
    borderRadius: radii.pill,
    backgroundColor: colors.surfaceTint,
    borderWidth: 1,
    borderColor: colors.goldBorder,
  },
  versionText: { ...typography.micro, color: colors.goldText },
  body: { flexShrink: 1 },
  bodyContent: { gap: spacing.xs, paddingVertical: spacing.xxs },
  lead: { ...typography.bodyStrong, color: colors.text, marginBottom: spacing.xxs },
  bulletRow: { flexDirection: "row", alignItems: "flex-start", gap: spacing.sm },
  dot: { width: 6, height: 6, borderRadius: radii.pill, backgroundColor: colors.goldFocus, marginTop: 7 },
  bulletText: { fontSize: 13.5, lineHeight: 20, fontWeight: "400", color: colors.text, flex: 1 },
  linkContainer: { alignSelf: "flex-start" },
  footer: { flexDirection: "row", gap: spacing.xs, paddingTop: spacing.xxs },
  declineSlot: { flex: 1 },
  agreeSlot: { flex: 1.4 },
});

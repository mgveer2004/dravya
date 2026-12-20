import { DIRECT_MESSAGE_MAX_LENGTH } from "@dravya/shared";
import Ionicons from "@expo/vector-icons/Ionicons";
import { useEffect, useState } from "react";
import { ActivityIndicator, Keyboard, Platform, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { PressableScale } from "../../../components/pressable-scale";
import { colors, radii, spacing, touchTarget, typography } from "../../../theme/tokens";
import { messagesPalette } from "../messages-palette";

/** Show the character counter once the draft is this close to the limit. */
const COUNTER_THRESHOLD = DIRECT_MESSAGE_MAX_LENGTH - 200;

type ChatComposerProps = {
  value: string;
  onChangeText: (text: string) => void;
  onSend: () => void;
  sending: boolean;
  error: string | null;
  onDismissError: () => void;
  bottomInset: number;
  placeholder?: string;
};

/** True while the software keyboard is up (the gesture-bar inset is then covered by the keyboard). */
function useKeyboardVisible(): boolean {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const showEvent = Platform.OS === "ios" ? "keyboardWillShow" : "keyboardDidShow";
    const hideEvent = Platform.OS === "ios" ? "keyboardWillHide" : "keyboardDidHide";
    const show = Keyboard.addListener(showEvent, () => setVisible(true));
    const hide = Keyboard.addListener(hideEvent, () => setVisible(false));
    return () => {
      show.remove();
      hide.remove();
    };
  }, []);
  return visible;
}

/** Bottom bar: dismissible send-error banner, multiline input, Send (disabled while empty or sending). */
export function ChatComposer({ value, onChangeText, onSend, sending, error, onDismissError, bottomInset, placeholder = "Message your ASM..." }: ChatComposerProps) {
  const keyboardVisible = useKeyboardVisible();
  const canSend = value.trim().length > 0 && !sending;
  const paddingBottom = keyboardVisible ? spacing.xs : Math.max(bottomInset, spacing.xs);

  return (
    <View style={[styles.bar, { paddingBottom }]}>
      {error ? (
        <View style={styles.error} accessibilityRole="alert" accessibilityLiveRegion="polite">
          <Ionicons name="alert-circle-outline" size={18} color={colors.status.error.fg} />
          <Text style={styles.errorText}>{error}</Text>
          <Pressable accessibilityRole="button" accessibilityLabel="Dismiss error" onPress={onDismissError} hitSlop={10} style={styles.dismiss}>
            <Ionicons name="close" size={18} color={colors.status.error.fg} />
          </Pressable>
        </View>
      ) : null}
      <View style={styles.row}>
        <View style={styles.inputWrap}>
          <TextInput
            value={value}
            onChangeText={onChangeText}
            placeholder={placeholder}
            placeholderTextColor={colors.placeholder}
            multiline
            maxLength={DIRECT_MESSAGE_MAX_LENGTH}
            style={styles.input}
            accessibilityLabel="Message"
            textAlignVertical="center"
          />
          {value.length > COUNTER_THRESHOLD ? (
            <Text style={styles.counter}>
              {value.length}/{DIRECT_MESSAGE_MAX_LENGTH}
            </Text>
          ) : null}
        </View>
        <PressableScale
          accessibilityRole="button"
          accessibilityLabel="Send"
          accessibilityState={{ disabled: !canSend, busy: sending }}
          disabled={!canSend}
          onPress={onSend}
          style={[styles.send, !canSend && styles.sendDisabled]}
          pressedStyle={styles.sendPressed}
        >
          {sending ? (
            <ActivityIndicator color={messagesPalette.onSendDisabled} />
          ) : (
            <Ionicons name="send" size={20} color={canSend ? messagesPalette.onSendActive : messagesPalette.onSendDisabled} />
          )}
        </PressableScale>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  bar: {
    paddingHorizontal: spacing.sm,
    paddingTop: spacing.xs,
    gap: spacing.xs,
    backgroundColor: messagesPalette.composerSurface,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: messagesPalette.composerHairline,
  },
  error: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.xs,
    paddingVertical: spacing.xs,
    paddingLeft: spacing.sm,
    paddingRight: spacing.xxs,
    borderRadius: radii.md,
    borderWidth: 1,
    backgroundColor: colors.status.error.bg,
    borderColor: colors.status.error.border,
  },
  errorText: { ...typography.caption, color: colors.status.error.fg, flex: 1 },
  dismiss: { width: 32, height: 32, alignItems: "center", justifyContent: "center" },
  row: { flexDirection: "row", alignItems: "flex-end", gap: spacing.xs },
  inputWrap: {
    flex: 1,
    minHeight: touchTarget.min,
    borderRadius: radii.xl,
    borderWidth: 1,
    borderColor: messagesPalette.inputBorder,
    backgroundColor: messagesPalette.inputSurface,
    paddingHorizontal: spacing.sm,
    justifyContent: "center",
  },
  input: { ...typography.body, fontSize: 15, color: colors.text, maxHeight: 120, paddingVertical: Platform.OS === "ios" ? 10 : 6 },
  counter: { ...typography.micro, color: colors.textMuted, alignSelf: "flex-end", paddingBottom: 4 },
  send: {
    width: touchTarget.min,
    height: touchTarget.min,
    borderRadius: radii.pill,
    backgroundColor: messagesPalette.sendActive,
    alignItems: "center",
    justifyContent: "center",
  },
  sendPressed: { backgroundColor: messagesPalette.sendPressed },
  sendDisabled: { backgroundColor: messagesPalette.sendDisabled },
});

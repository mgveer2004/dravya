import Ionicons from "@expo/vector-icons/Ionicons";
import { useState } from "react";
import { KeyboardAvoidingView, Modal, Platform, Pressable, StyleSheet, Text, View } from "react-native";
import { Banner } from "../../../components/banner";
import { Button } from "../../../components/button";
import { ChipSelect } from "../../../components/chip-select";
import { TextField } from "../../../components/text-field";
import { useSinglePress } from "../../../hooks/use-single-press";
import { colors, fontScale, radii, shadows, spacing, typography } from "../../../theme/tokens";
import { FIELD_SPEC, FILL_ONCE_NOTICE, fieldTier, type FieldAction } from "../profile-edit";

type Props = {
  action: FieldAction | null;
  /** Stored value of the field, prefilled when editing. */
  initial: string | null;
  saving: boolean;
  error: string | null;
  onSave: (value: string | null) => Promise<void>;
  onClose: () => void;
};

/**
 * Centered profile field editor (design system §7: 22px white card, #EAECEF hairline, scrim): chips for Clinic Tier,
 * Gender and OPD Window, a matching keyboard for contact and registration numbers. Fill-once fields carry a quiet
 * notice that only the ASM can change them after saving. Mount with a fresh `key` per open.
 */
export function ProfileFieldEditModal({ action, initial, saving, error, onSave, onClose }: Props) {
  const [value, setValue] = useState<string | null>(initial);
  const save = useSinglePress(() => onSave(value));
  const spec = action ? FIELD_SPEC[action.field] : null;
  const title = spec && action ? `${action.mode === "add" ? "Add" : "Edit"} ${spec.label}` : "";

  return (
    <Modal visible={action !== null} transparent animationType="fade" onRequestClose={onClose} statusBarTranslucent>
      <View style={styles.scrim}>
        <Pressable style={StyleSheet.absoluteFill} onPress={onClose} accessibilityRole="button" accessibilityLabel={`Close ${title}`} />
        <KeyboardAvoidingView style={styles.center} behavior={Platform.OS === "ios" ? "padding" : "height"} pointerEvents="box-none">
          {spec && action ? (
            <View style={styles.card} accessibilityViewIsModal>
              <Text style={styles.title} numberOfLines={1} maxFontSizeMultiplier={fontScale.header} accessibilityRole="header">
                {title}
              </Text>
              {spec.control === "chips" ? (
                <ChipSelect label={spec.label} options={spec.options ?? []} value={value} onChange={setValue} allowClear={fieldTier(action.field) === "editable"} />
              ) : (
                <TextField
                  label={spec.label}
                  value={value ?? ""}
                  onChangeText={setValue}
                  placeholder={spec.placeholder}
                  keyboardType={spec.keyboard ?? "default"}
                  autoCapitalize={spec.autoCapitalize ?? "sentences"}
                  autoCorrect={false}
                  maxLength={action.field === "email" ? 254 : 40}
                  autoFocus
                  returnKeyType="done"
                  onSubmitEditing={save}
                />
              )}
              {fieldTier(action.field) === "fill_once" ? (
                <View style={styles.notice}>
                  <Ionicons name="lock-closed-outline" size={14} color={colors.textMuted} />
                  <Text style={styles.noticeText} numberOfLines={2}>
                    {FILL_ONCE_NOTICE}
                  </Text>
                </View>
              ) : null}
              {error ? <Banner tone="danger" message={error} /> : null}
              <View style={styles.footer}>
                <Button label="Cancel" variant="secondary" onPress={onClose} disabled={saving} containerStyle={styles.flex} />
                <Button label="Save" onPress={save} loading={saving} disabled={saving} containerStyle={styles.flex} />
              </View>
            </View>
          ) : null}
        </KeyboardAvoidingView>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  scrim: { flex: 1, backgroundColor: colors.scrim },
  center: { flex: 1, alignItems: "center", justifyContent: "center" },
  card: {
    width: "92%",
    maxWidth: 420,
    gap: spacing.sm,
    padding: spacing.screen,
    borderRadius: radii.xl,
    borderWidth: 1,
    borderColor: colors.borderModal,
    backgroundColor: colors.surface,
    ...shadows.modal,
  },
  title: { ...typography.heading, color: colors.text },
  notice: { flexDirection: "row", alignItems: "center", gap: 6 },
  noticeText: { flexShrink: 1, ...typography.caption, color: colors.textMuted },
  footer: { flexDirection: "row", gap: spacing.xs, paddingTop: spacing.xxs },
});

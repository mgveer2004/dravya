import { StyleSheet, View } from "react-native";
import { ChipSelect } from "../../../components/chip-select";
import { TextField } from "../../../components/text-field";
import { spacing } from "../../../theme/tokens";
import { OTHER_REASON, REASON_NOTE_MAX_LENGTH } from "../view-models";

type Props = {
  label: string;
  options: readonly string[];
  choice: string | null;
  onChoice: (choice: string | null) => void;
  note: string;
  onNote: (note: string) => void;
  error?: string | null;
  disabled?: boolean;
};

/** Required quick-reason chips plus a note that becomes required for "Other". */
export function ReasonPicker({ label, options, choice, onChoice, note, onNote, error, disabled = false }: Props) {
  const isOther = choice === OTHER_REASON;
  return (
    <View style={styles.wrapper} pointerEvents={disabled ? "none" : "auto"}>
      <ChipSelect label={label} options={options.map((option) => ({ value: option, label: option }))} value={choice} onChange={onChoice} error={error} />
      <TextField
        label={isOther ? "Details (required)" : "Details (optional)"}
        value={note}
        onChangeText={onNote}
        maxLength={REASON_NOTE_MAX_LENGTH}
        placeholder={isOther ? "Describe the reason" : "Add a short note"}
        returnKeyType="done"
        editable={!disabled}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  wrapper: { gap: spacing.sm },
});

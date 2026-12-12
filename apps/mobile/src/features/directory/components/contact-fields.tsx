import { StyleSheet, View } from "react-native";
import { TextField } from "../../../components/text-field";
import { spacing } from "../../../theme/tokens";

export type ContactValues = { phone: string; whatsappNumber: string; email: string };

type Props = {
  phoneLabel: string;
  value: ContactValues;
  onChange: (change: Partial<ContactValues>) => void;
  errors: { phone?: string; whatsappNumber?: string; email?: string };
};

/** Section 3: optional phone, WhatsApp and email with matching keyboards (validated by the shared Zod schema on submit). */
export function ContactFields({ phoneLabel, value, onChange, errors }: Props) {
  return (
    <View style={styles.group}>
      <TextField
        label={phoneLabel}
        value={value.phone}
        onChangeText={(phone) => onChange({ phone })}
        placeholder="e.g. 98450 12345"
        keyboardType="phone-pad"
        textContentType="telephoneNumber"
        autoComplete="tel"
        maxLength={20}
        error={errors.phone}
      />
      <TextField
        label="WhatsApp number"
        value={value.whatsappNumber}
        onChangeText={(whatsappNumber) => onChange({ whatsappNumber })}
        placeholder="e.g. 98450 12345"
        keyboardType="phone-pad"
        maxLength={20}
        error={errors.whatsappNumber}
      />
      <TextField
        label="Email / Gmail"
        value={value.email}
        onChangeText={(email) => onChange({ email })}
        placeholder="e.g. name@gmail.com"
        keyboardType="email-address"
        textContentType="emailAddress"
        autoComplete="email"
        autoCapitalize="none"
        maxLength={254}
        error={errors.email}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  group: { gap: spacing.sm },
});

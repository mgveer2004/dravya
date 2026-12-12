import Ionicons from "@expo/vector-icons/Ionicons";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { Button } from "../../components/button";
import { colors, fontScale, radii, spacing, touchTarget, typography } from "../../theme/tokens";
import { FULL_TERMS_SECTIONS, TERMS_INTRO, TERMS_TITLE, TERMS_VERSION, TERMS_VERSION_LABEL } from "./termsContent";

/** Expanded mode: sticky header, all 15 numbered sections, and a Done Reading button back to the compact consent view. */
export function TermsReader({ onClose }: { onClose: () => void }) {
  return (
    <View style={styles.root}>
      <View style={styles.header}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Back to Consent"
          onPress={onClose}
          hitSlop={8}
          style={styles.back}
        >
          <Ionicons name="arrow-back" size={18} color={colors.goldText} />
          <Text style={styles.backText} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
            Back to Consent
          </Text>
        </Pressable>
        <Text style={styles.headerTitle} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
          Terms &amp; Conditions · v{TERMS_VERSION}
        </Text>
      </View>

      <ScrollView style={styles.scroll} contentContainerStyle={styles.content} showsVerticalScrollIndicator>
        <Text style={styles.docTitle} accessibilityRole="header">
          {TERMS_TITLE}
        </Text>
        <Text style={styles.docVersion}>{TERMS_VERSION_LABEL}</Text>
        <Text style={styles.intro}>{TERMS_INTRO}</Text>

        {FULL_TERMS_SECTIONS.map((section) => (
          <View key={section.number} style={styles.section}>
            <Text style={styles.sectionTitle} accessibilityRole="header">
              {section.number}. {section.title}
            </Text>
            {section.clauses.map((clause, index) => (
              <Text key={`${section.number}-${index}`} style={styles.clause}>
                {clause.ref ? <Text style={styles.clauseRef}>{clause.ref} </Text> : null}
                {clause.heading ? <Text style={styles.clauseHeading}>{clause.heading} </Text> : null}
                {clause.text}
              </Text>
            ))}
          </View>
        ))}
      </ScrollView>

      <View style={styles.footer}>
        <Button label="Done Reading" onPress={onClose} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  header: {
    gap: spacing.xxs,
    paddingBottom: spacing.sm,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
    backgroundColor: colors.surface,
  },
  back: { flexDirection: "row", alignItems: "center", gap: spacing.xxs, minHeight: touchTarget.min, alignSelf: "flex-start" },
  backText: { ...typography.bodyStrong, color: colors.goldText },
  headerTitle: { ...typography.eyebrow, color: colors.textSecondary },
  scroll: { flex: 1 },
  content: { paddingVertical: spacing.md, gap: spacing.md },
  docTitle: { ...typography.heading, color: colors.text },
  docVersion: { ...typography.caption, color: colors.textMuted, marginTop: -spacing.xs },
  intro: { ...typography.body, color: colors.textSecondary },
  section: {
    gap: spacing.xs,
    padding: spacing.sm,
    paddingHorizontal: spacing.md,
    borderRadius: radii.md,
    backgroundColor: colors.surfaceInput,
  },
  sectionTitle: { ...typography.cardTitle, color: colors.text },
  clause: { fontSize: 13.5, lineHeight: 20, fontWeight: "400", color: colors.text },
  clauseRef: { fontWeight: "700", color: colors.goldText },
  clauseHeading: { fontWeight: "700", color: colors.text },
  footer: { paddingTop: spacing.sm, borderTopWidth: 1, borderTopColor: colors.border, backgroundColor: colors.surface },
});

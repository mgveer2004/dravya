import type { ReactNode } from "react";
import { KeyboardAvoidingView, Platform, ScrollView, StyleSheet, useWindowDimensions, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { getScreenPadding, spacing } from "../theme/tokens";
import { AmbientGoldCanvas } from "./ambient-gold-canvas";

/**
 * Scaffold for every form / setup screen: ambient champagne canvas, safe areas, keyboard avoidance, and a scroll view
 * so primary buttons stay reachable on small Android screens. `footer` is pinned under the scroll content.
 */
export function FormScreen({ children, footer }: { children: ReactNode; footer?: ReactNode }) {
  const { width } = useWindowDimensions();
  const gutter = getScreenPadding(width);
  return (
    <AmbientGoldCanvas>
      <SafeAreaView style={styles.flex} edges={["top", "bottom", "left", "right"]}>
        <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === "ios" ? "padding" : "height"}>
          <ScrollView
            contentContainerStyle={[styles.content, { paddingHorizontal: gutter }]}
            keyboardShouldPersistTaps="handled"
            showsVerticalScrollIndicator={false}
          >
            {children}
          </ScrollView>
          {footer ? <View style={[styles.footer, { paddingHorizontal: gutter }]}>{footer}</View> : null}
        </KeyboardAvoidingView>
      </SafeAreaView>
    </AmbientGoldCanvas>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  content: { flexGrow: 1, paddingVertical: spacing.lg, gap: spacing.md },
  footer: { paddingTop: spacing.xs, paddingBottom: spacing.md, gap: spacing.xs },
});

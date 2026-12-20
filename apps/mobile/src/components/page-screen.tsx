import Ionicons from "@expo/vector-icons/Ionicons";
import type { Href } from "expo-router";
import type { ReactNode } from "react";
import { KeyboardAvoidingView, Platform, RefreshControl, ScrollView, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { SafeAreaView, useSafeAreaInsets } from "react-native-safe-area-context";
import { useGuardedBack } from "../hooks/use-guarded-navigate";
import { colors, fontScale, getScreenPadding, spacing, touchTarget, typography } from "../theme/tokens";
import { AmbientScreenBackdrop } from "./ambient-screen-backdrop";
import { PressableScale } from "./pressable-scale";

type PageScreenProps = {
  title: string;
  subtitle?: string;
  /** Show a back arrow (screens opened from a shortcut rather than from the tab bar). */
  showBack?: boolean;
  /** Where Back lands when there is no screen beneath this one. */
  backFallback?: Href;
  refreshing?: boolean;
  onRefresh?: () => void;
  /** Compact actions at the right end of the title row (e.g. 44 x 44 icon buttons). */
  headerRight?: ReactNode;
  children: ReactNode;
};

/** Scrollable themed page on the ambient canvas with a title row; clears the bottom tab bar. */
export function PageScreen({
  title,
  subtitle,
  showBack = false,
  backFallback = "/(mr)",
  refreshing = false,
  onRefresh,
  headerRight,
  children,
}: PageScreenProps) {
  const goBack = useGuardedBack(backFallback);
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const gutter = getScreenPadding(width);

  return (
    <AmbientScreenBackdrop>
      <SafeAreaView style={styles.safe} edges={["top", "left", "right"]}>
        <KeyboardAvoidingView style={styles.safe} behavior={Platform.OS === "ios" ? "padding" : undefined}>
        <ScrollView
          contentContainerStyle={[styles.content, { paddingHorizontal: gutter, paddingBottom: insets.bottom + 96 }]}
          showsVerticalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
          refreshControl={
            onRefresh ? (
              <RefreshControl refreshing={refreshing} onRefresh={onRefresh} colors={[colors.goldText]} tintColor={colors.goldText} />
            ) : undefined
          }
        >
          <View style={styles.titleRow}>
            {showBack ? (
              <PressableScale
                accessibilityLabel="Back"
                onPress={goBack}
                containerStyle={styles.back}
                style={styles.backInner}
              >
                <Ionicons name="arrow-back" size={24} color={colors.text} />
              </PressableScale>
            ) : null}
            <View style={styles.titles}>
              <Text
                style={styles.title}
                numberOfLines={1}
                adjustsFontSizeToFit={headerRight !== undefined}
                minimumFontScale={0.8}
                maxFontSizeMultiplier={fontScale.header}
                accessibilityRole="header"
              >
                {title}
              </Text>
              {subtitle ? (
                <Text style={styles.subtitle} numberOfLines={2}>
                  {subtitle}
                </Text>
              ) : null}
            </View>
            {headerRight}
          </View>
          {children}
        </ScrollView>
        </KeyboardAvoidingView>
      </SafeAreaView>
    </AmbientScreenBackdrop>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  content: { paddingTop: spacing.xs, gap: spacing.md },
  titleRow: { flexDirection: "row", alignItems: "center", gap: spacing.xxs, minHeight: touchTarget.min },
  back: { marginLeft: -spacing.xs },
  backInner: { width: touchTarget.min, height: touchTarget.min, alignItems: "center", justifyContent: "center" },
  titles: { flex: 1, minWidth: 0 },
  title: { ...typography.display, color: colors.text },
  subtitle: { ...typography.body, color: colors.textSecondary },
});

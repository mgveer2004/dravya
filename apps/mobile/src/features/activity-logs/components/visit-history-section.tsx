import { StyleSheet, Text, View } from "react-native";
import { Banner } from "../../../components/banner";
import { colors, fontScale, spacing, typography } from "../../../theme/tokens";
import type { RecapState } from "../recap-loader";
import { buildRecapCard, emptyRecapMessage, NO_VISITS_TITLE, visitHistoryCaption } from "../screen-model";
import { ActivityStateCard } from "./activity-state-card";
import { RecapCard } from "./recap-card";

type VisitHistorySectionProps = { state: RecapState; onRetry: () => void; onOlder: () => void; onNewer: () => void };

/** `Visit History · Last 2 visits` heading, then a loading / error / empty card or the `<` date `>` recap card. */
export function VisitHistorySection({ state, onRetry, onOlder, onNewer }: VisitHistorySectionProps) {
  const card = state.status === "ready" && state.list ? buildRecapCard(state.list, state.index) : null;
  const caption = state.status === "ready" ? visitHistoryCaption(state.list?.recaps.length ?? 0) : null;
  const kind = state.target?.kind ?? "doctor";

  return (
    <View style={styles.section}>
      <View style={styles.heading}>
        <Text style={styles.title} accessibilityRole="header" maxFontSizeMultiplier={fontScale.header}>
          Visit History
        </Text>
        {caption ? (
          <Text style={styles.caption} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
            {caption}
          </Text>
        ) : null}
      </View>
      {state.status === "idle" || state.status === "loading" ? <ActivityStateCard kind="loading" message="Loading the last 8 visits…" /> : null}
      {state.status === "error" && state.message ? <ActivityStateCard kind="error" message={state.message} onRetry={onRetry} /> : null}
      {state.status === "ready" && state.message ? <Banner tone="warning" message={state.message} /> : null}
      {state.status === "ready" && !card ? <ActivityStateCard kind="empty" title={NO_VISITS_TITLE} message={emptyRecapMessage(kind)} /> : null}
      {card ? <RecapCard card={card} onOlder={onOlder} onNewer={onNewer} /> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  section: { gap: spacing.xs },
  heading: { flexDirection: "row", alignItems: "baseline", justifyContent: "space-between", gap: spacing.sm },
  title: { ...typography.heading, color: colors.text, flexShrink: 1 },
  caption: { ...typography.caption, color: colors.textMuted, flexShrink: 0 },
});

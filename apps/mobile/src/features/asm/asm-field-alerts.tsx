import { StyleSheet, Text, View } from "react-native";
import type { NotificationItem, SlimFieldAlert } from "../../api/read-models";
import { Badge } from "../../components/home-ui";
import { notificationCategory } from "../../home/notification-meta";
import { colors, spacing, typography } from "../../theme/tokens";
import { formatIstDateTime } from "../../utils/ist-date";
import { alertBadge, alertSentence } from "./asm-labels";
import { AsmHomeSection } from "./asm-home-section";

const PREVIEW = 3;

type AsmFieldAlertsProps = {
  /** Today's field alerts; null when they could not be read or the snapshot is from an older day. */
  alerts: readonly SlimFieldAlert[] | null;
  /** Shown only when there are no field alerts today. */
  unreadNotifications: readonly NotificationItem[];
  onViewAll: () => void;
};

/** Top 3 real field alerts (else unread notifications); a calm empty state when there are none. */
export function AsmFieldAlerts({ alerts, unreadNotifications, onViewAll }: AsmFieldAlertsProps) {
  const fieldRows = (alerts ?? []).slice(0, PREVIEW);
  const noticeRows = fieldRows.length === 0 ? unreadNotifications.slice(0, PREVIEW) : [];

  return (
    <AsmHomeSection title="Field Alerts" linkLabel="View All →" onLink={onViewAll}>
      {fieldRows.map((alert, index) => {
        const badge = alertBadge(alert.alert_type);
        return (
          <View key={alert.id} style={[styles.row, index > 0 && styles.divider]} accessible accessibilityLabel={`${badge.label}. ${alertSentence(alert)}`}>
            <View style={styles.top}>
              <Badge label={badge.label} tone={badge.tone} />
              <Text style={styles.time}>{formatIstDateTime(alert.occurred_at)}</Text>
            </View>
            <Text style={styles.body} numberOfLines={2}>
              {alertSentence(alert)}
            </Text>
          </View>
        );
      })}
      {noticeRows.map((item, index) => {
        const category = notificationCategory(item.type);
        return (
          <View key={item.id} style={[styles.row, index > 0 && styles.divider]} accessible accessibilityLabel={`${category.label}. ${item.title}`}>
            <View style={styles.top}>
              <Badge label={category.label} tone={category.tone} />
              <Text style={styles.time}>{formatIstDateTime(item.created_at)}</Text>
            </View>
            <Text style={styles.title} numberOfLines={1}>
              {item.title}
            </Text>
            <Text style={styles.body} numberOfLines={2}>
              {item.body}
            </Text>
          </View>
        );
      })}
      {fieldRows.length === 0 && noticeRows.length === 0 ? (
        <Text style={styles.empty}>{alerts === null ? "Field alerts couldn't load. Pull down to try again." : "No open field alerts today."}</Text>
      ) : null}
    </AsmHomeSection>
  );
}

const styles = StyleSheet.create({
  row: { gap: spacing.xxs },
  divider: { borderTopWidth: 1, borderTopColor: colors.hairlineWarm, paddingTop: spacing.sm },
  top: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: spacing.xs },
  time: { ...typography.caption, color: colors.textMuted },
  title: { ...typography.bodyStrong, color: colors.text },
  body: { ...typography.body, color: colors.textSecondary },
  empty: { ...typography.body, color: colors.textMuted },
});

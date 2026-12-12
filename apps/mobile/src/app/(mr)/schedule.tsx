import Ionicons from "@expo/vector-icons/Ionicons";
import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { ActivityIndicator, StyleSheet, Text, View } from "react-native";
import { PageScreen } from "../../components/page-screen";
import { buildUpcomingSchedule, getUpcomingRange, type UpcomingDay } from "../../features/home/upcoming-schedule";
import { useUserId } from "../../home/use-home-data";
import { endpoints } from "../../services/runtime";
import { colors, radii, shadows, spacing, typography } from "../../theme/tokens";
import { formatIstDateLabel, getCurrentIstDateString } from "../../utils/ist-date";

/** Read-only week-ahead: the doctors the ASM has planned for the next 7 days (published plans only). */
export default function MrSchedule() {
  const userId = useUserId();
  const todayIst = getCurrentIstDateString();
  const range = getUpcomingRange(todayIst);
  const query = useQuery({
    queryKey: ["upcoming-routes", userId, range.from, range.to],
    queryFn: ({ signal }) => endpoints.getRoutes({ from: range.from, to: range.to, limit: 100 }, signal),
    enabled: userId !== null,
    retry: false,
  });
  const days = useMemo(() => buildUpcomingSchedule(query.data?.items ?? [], todayIst), [query.data, todayIst]);

  return (
    <PageScreen title="Upcoming Doctors" subtitle="Planned by your ASM for the next 7 days. Read-only." showBack>
      {query.isLoading ? (
        <ActivityIndicator color={colors.goldText} style={styles.spinner} />
      ) : query.isError ? (
        <Notice icon="cloud-offline-outline" title="Couldn't load the schedule" body="Upcoming days need an internet connection. Try again when you're back online." onRetry={() => void query.refetch()} />
      ) : days.length === 0 ? (
        <Notice icon="calendar-clear-outline" title="Nothing planned yet" body="Your ASM hasn't published any routes for the coming days." />
      ) : (
        days.map((day) => <DayCard key={day.istDate} day={day} />)
      )}
    </PageScreen>
  );
}

function DayCard({ day }: { day: UpcomingDay }) {
  return (
    <View style={styles.card}>
      <View style={styles.dayHeader}>
        <Text style={styles.dayTitle}>{formatIstDateLabel(day.istDate)}</Text>
        {day.kind === "OFF_DUTY" ? (
          <View style={styles.offPill}>
            <Text style={styles.offText}>Off-duty</Text>
          </View>
        ) : (
          <View style={styles.countPill}>
            <Text style={styles.countText}>
              {day.doctors.length} {day.doctors.length === 1 ? "doctor" : "doctors"}
            </Text>
          </View>
        )}
      </View>
      {day.kind === "WORKDAY" ? (
        <>
          {day.doctors.length === 0 ? <Text style={styles.muted}>No doctors planned.</Text> : null}
          {day.doctors.map((doctor) => (
            <View key={doctor.id} style={styles.doctorRow}>
              <Ionicons name="medkit-outline" size={16} color={colors.goldText} />
              <View style={styles.doctorBody}>
                <Text style={styles.doctorName} numberOfLines={1}>
                  {doctor.name}
                </Text>
                {doctor.subtitle ? (
                  <Text style={styles.muted} numberOfLines={1}>
                    {doctor.subtitle}
                  </Text>
                ) : null}
              </View>
            </View>
          ))}
          {day.chemistCount > 0 ? <Text style={styles.muted}>+ {day.chemistCount} {day.chemistCount === 1 ? "chemist" : "chemists"}</Text> : null}
        </>
      ) : null}
    </View>
  );
}

function Notice({ icon, title, body, onRetry }: { icon: keyof typeof Ionicons.glyphMap; title: string; body: string; onRetry?: () => void }) {
  return (
    <View style={styles.notice}>
      <View style={styles.iconCircle}>
        <Ionicons name={icon} size={20} color={colors.goldText} />
      </View>
      <Text style={styles.noticeTitle}>{title}</Text>
      <Text style={styles.noticeBody}>{body}</Text>
      {onRetry ? (
        <Text style={styles.retry} onPress={onRetry} accessibilityRole="button">
          Try again
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  spinner: { marginTop: spacing.xl },
  card: { gap: spacing.xs, padding: spacing.md, borderRadius: radii.lg, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border, ...shadows.card },
  dayHeader: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: spacing.xs },
  dayTitle: { ...typography.heading, color: colors.text },
  countPill: { height: 24, paddingHorizontal: 10, justifyContent: "center", borderRadius: radii.pill, backgroundColor: colors.surfaceTint, borderWidth: 1, borderColor: colors.goldBorder },
  countText: { ...typography.micro, color: colors.goldText },
  offPill: { height: 24, paddingHorizontal: 10, justifyContent: "center", borderRadius: radii.pill, backgroundColor: colors.surfaceMuted, borderWidth: 1, borderColor: colors.borderDisabled },
  offText: { ...typography.micro, color: colors.textSecondary },
  doctorRow: { flexDirection: "row", alignItems: "center", gap: spacing.xs, minHeight: 36 },
  doctorBody: { flex: 1, minWidth: 0 },
  doctorName: { ...typography.bodyStrong, color: colors.text },
  muted: { ...typography.caption, color: colors.textMuted },
  notice: { alignItems: "center", gap: spacing.xs, padding: spacing.lg, borderRadius: radii.xl, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border },
  iconCircle: { width: 38, height: 38, borderRadius: radii.pill, backgroundColor: colors.surfaceTint, alignItems: "center", justifyContent: "center" },
  noticeTitle: { ...typography.heading, color: colors.text, textAlign: "center" },
  noticeBody: { ...typography.body, color: colors.textSecondary, textAlign: "center" },
  retry: { ...typography.bodyStrong, color: colors.goldText, paddingVertical: spacing.xs },
});

import Ionicons from "@expo/vector-icons/Ionicons";
import { shiftMonthYear, type MrProfileResponse, type UserStatus } from "@dravya/shared";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { ActivityIndicator, Linking, StyleSheet, Text, View } from "react-native";
import { ApiError } from "../../api/errors";
import { Banner } from "../../components/banner";
import { Button } from "../../components/button";
import { Badge, type Tone } from "../../components/home-ui";
import { PageScreen } from "../../components/page-screen";
import { PressableScale } from "../../components/pressable-scale";
import { useToast } from "../../components/toast";
import { useGuardedNavigate } from "../../hooks/use-guarded-navigate";
import { useUserRefresh } from "../../hooks/use-user-refresh";
import { endpoints } from "../../services/runtime";
import { colors, fontScale, radii, shadows, spacing, tabularNums, touchTarget, typography } from "../../theme/tokens";
import { getCurrentIstDateString } from "../../utils/ist-date";
import { AsmHomeSection } from "./asm-home-section";
import { AsmMrMonthCard, type MonthCardData } from "./asm-mr-month-card";
import {
  classifyProfileMonth,
  currentIstMonth,
  describeProfileLoadError,
  describeTargetState,
  formatJoinedDate,
  formatMailtoUrl,
  formatTelUrl,
  formatTodayEodSummary,
  isMrId,
  monthDateRange,
  MR_PROFILE_QUERY_KEY,
  profileMonthNav,
  statusLabel,
} from "./asm-mr-profile";
import { AsmMrStatusSheet } from "./asm-mr-status-sheet";
import { AsmPobTargetModal } from "./asm-pob-target-modal";
import { initialsOf } from "./asm-team-roster";
import { canManageMr, SUSPENDED_BANNER } from "./asm-territories";
import { useAsmHomeView } from "./use-asm-home-view";

const AVATAR_SIZE = 64;
const STATUS_TONE: Record<UserStatus, Tone> = { ACTIVE: "success", SUSPENDED: "warning", EXITED: "neutral" };

/** 4xx answers (not found, not on the team, bad range) are final; only network and 5xx failures retry. */
const retryProfile = (failures: number, err: unknown) => !(err instanceof ApiError && err.status < 500) && failures < 2;

/** One MR's executive profile: identity and contact, a 12-month POB / target switcher, territory and today's EOD. */
export function AsmMrProfileView({ mrId }: { mrId: string }) {
  const open = useGuardedNavigate();
  const queryClient = useQueryClient();
  const home = useAsmHomeView();
  const [todayIst] = useState(() => getCurrentIstDateString());
  const [selectedMonth, setSelectedMonth] = useState(() => currentIstMonth(todayIst));
  const [targetOpen, setTargetOpen] = useState(false);
  const [manageOpen, setManageOpen] = useState(false);
  const validId = isMrId(mrId);
  const nav = profileMonthNav(selectedMonth, todayIst);

  const query = useQuery({
    queryKey: [MR_PROFILE_QUERY_KEY, mrId, nav.monthYear],
    queryFn: ({ signal }) => endpoints.getMrProfile({ mrId, ...monthDateRange(nav.monthYear, todayIst) }, signal),
    enabled: validId,
    placeholderData: keepPreviousData,
    retry: retryProfile,
  });
  const pull = useUserRefresh(() => queryClient.invalidateQueries({ queryKey: [MR_PROFILE_QUERY_KEY, mrId] }));

  // Identity, Areas and territory counts do not change with the month, so the last good answer keeps the page up
  // while a month loads or fails.
  const [profile, setProfile] = useState<MrProfileResponse | null>(null);
  if (query.data && query.data !== profile && query.data.mr.id === mrId) setProfile(query.data);

  const monthSource = query.data?.mr.id === mrId ? query.data : undefined;
  const shownMonth = monthSource?.period.from.slice(0, 7) ?? null;
  const month: MonthCardData | null =
    monthSource && shownMonth
      ? { monthYear: shownMonth, kind: classifyProfileMonth(shownMonth, todayIst), monthly: monthSource.monthly, target: monthSource.target ?? null }
      : null;
  const switching = query.isPlaceholderData || (query.isFetching && !monthSource);
  const monthError = !monthSource && query.isError ? describeProfileLoadError(query.error) : null;
  const canSetTarget = month !== null && !switching && describeTargetState(month.target, month.kind).canEdit;

  const teamRow = home.view && !home.view.stale ? (home.view.team.find((row) => row.mrId === mrId) ?? null) : null;
  const pageError = !validId ? describeProfileLoadError(new ApiError(404, "MR_NOT_FOUND")) : !profile && query.isError ? describeProfileLoadError(query.error) : null;
  const status = profile?.mr.status ?? null;
  const manageable = status !== null && canManageMr(status);

  return (
    <PageScreen
      title="MR Profile"
      subtitle={profile ? (profile.mr.employee_code ?? profile.mr.full_name) : undefined}
      showBack
      backFallback="/(asm)/(tabs)/team"
      refreshing={pull.refreshing}
      onRefresh={validId ? () => void pull.refresh() : undefined}
      headerRight={
        manageable ? (
          <PressableScale accessibilityRole="button" accessibilityLabel="Manage MR" onPress={() => setManageOpen(true)} hitSlop={4} style={styles.manage}>
            <Ionicons name="ellipsis-horizontal" size={22} color={colors.text} />
          </PressableScale>
        ) : undefined
      }
    >
      {pageError ? (
        <View style={styles.errorCard} accessibilityRole="alert">
          <Ionicons name={pageError.canRetry ? "cloud-offline-outline" : "person-circle-outline"} size={32} color={colors.goldText} />
          <Text style={styles.errorTitle} maxFontSizeMultiplier={fontScale.header}>
            {pageError.title}
          </Text>
          <Text style={styles.errorMessage}>{pageError.message}</Text>
          {pageError.canRetry ? <Button label="Retry" variant="secondary" leadingIcon="refresh" onPress={() => void query.refetch()} /> : null}
        </View>
      ) : !profile ? (
        <ActivityIndicator style={styles.spinner} size="large" color={colors.goldText} />
      ) : (
        <>
          {status === "SUSPENDED" ? <Banner tone="warning" message={SUSPENDED_BANNER} /> : null}
          {status !== null && !manageable ? (
            <View style={styles.readOnly} accessible accessibilityLabel="Exited. This profile is read-only.">
              <Badge label="Exited" tone="neutral" icon="lock-closed-outline" />
              <Text style={styles.muted} maxFontSizeMultiplier={fontScale.header}>
                Left the company · Read-only profile
              </Text>
            </View>
          ) : null}
          <ProfileHero profile={profile} onChat={() => open(`/(asm)/messages/${mrId}`)} />
          <AsmMrMonthCard
            nav={nav}
            onOlder={() => setSelectedMonth(shiftMonthYear(nav.monthYear, -1))}
            onNewer={() => setSelectedMonth(shiftMonthYear(nav.monthYear, 1))}
            month={month}
            loading={switching}
            error={monthError}
            onRetry={() => void query.refetch()}
            onTarget={() => (canSetTarget ? setTargetOpen(true) : undefined)}
          />
          <TerritoryCard profile={profile} />
          <AsmHomeSection title="Daily EOD Report">
            <Text style={styles.eodSummary} maxFontSizeMultiplier={fontScale.header}>
              {formatTodayEodSummary(teamRow)}
            </Text>
            <Button
              label="View Daily EOD Report"
              variant="secondary"
              leadingIcon="document-text-outline"
              onPress={() => open(`/(asm)/mr/${mrId}/eod`)}
            />
          </AsmHomeSection>
          <ContactCard profile={profile} />
          {month ? (
            <AsmPobTargetModal
              visible={targetOpen}
              mrId={mrId}
              mrName={profile.mr.full_name}
              monthYear={month.monthYear}
              target={month.target}
              onClose={() => setTargetOpen(false)}
            />
          ) : null}
          {manageable && status !== null ? (
            <AsmMrStatusSheet
              visible={manageOpen}
              mrId={mrId}
              mrName={profile.mr.full_name}
              status={status}
              onClose={() => setManageOpen(false)}
              onManageTerritory={() => {
                setManageOpen(false);
                open("/(asm)/territories");
              }}
              onChanged={() => home.refetch()}
            />
          ) : null}
        </>
      )}
    </PageScreen>
  );
}

function useOpenUrl() {
  const toast = useToast();
  return async (url: string | null, what: string) => {
    if (!url) return;
    try {
      await Linking.openURL(url);
    } catch {
      toast.show(`No app on this phone can open ${what}.`, "info");
    }
  };
}

function ProfileHero({ profile, onChat }: { profile: MrProfileResponse; onChat: () => void }) {
  const openUrl = useOpenUrl();
  const { mr, areas } = profile;
  const telUrl = formatTelUrl(mr.phone);
  const mailUrl = formatMailtoUrl(mr.email);
  return (
    <View style={styles.card}>
      <View style={styles.heroTop}>
        <View style={styles.avatar}>
          <Text style={styles.initials} maxFontSizeMultiplier={fontScale.header}>
            {initialsOf(mr.full_name)}
          </Text>
        </View>
        <View style={styles.identity}>
          <Text style={styles.name} numberOfLines={2} maxFontSizeMultiplier={fontScale.header} accessibilityRole="header">
            {mr.full_name}
          </Text>
          <View style={styles.metaRow}>
            <Badge label={statusLabel(mr.status)} tone={STATUS_TONE[mr.status]} />
            {mr.employee_code ? (
              <Text style={styles.code} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
                {mr.employee_code}
              </Text>
            ) : null}
          </View>
        </View>
      </View>
      {areas.length > 0 ? (
        <View style={styles.chips} accessible accessibilityLabel={`Areas: ${areas.map((area) => area.code).join(", ")}`}>
          {areas.map((area) => (
            <View key={area.id} style={styles.chip}>
              <Text style={styles.chipText} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
                {area.code}
              </Text>
            </View>
          ))}
        </View>
      ) : (
        <Text style={styles.muted}>No areas assigned</Text>
      )}
      <View style={styles.quickActions}>
        <QuickAction icon="call-outline" label="Call" disabled={!telUrl} onPress={() => void openUrl(telUrl, "a phone call")} />
        <QuickAction icon="chatbubble-ellipses-outline" label="Chat" onPress={onChat} />
        <QuickAction icon="mail-outline" label="Email" disabled={!mailUrl} onPress={() => void openUrl(mailUrl, "email")} />
      </View>
    </View>
  );
}

function QuickAction({ icon, label, disabled = false, onPress }: { icon: keyof typeof Ionicons.glyphMap; label: string; disabled?: boolean; onPress: () => void }) {
  return (
    <PressableScale
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      containerStyle={styles.flex}
      style={[styles.quickAction, disabled && styles.quickActionDisabled]}
    >
      <Ionicons name={icon} size={18} color={disabled ? colors.textMuted : colors.goldText} />
      <Text style={[styles.quickLabel, disabled && styles.quickLabelDisabled]} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
        {label}
      </Text>
    </PressableScale>
  );
}

function TerritoryCard({ profile }: { profile: MrProfileResponse }) {
  const { areas, territory_counts: counts } = profile;
  return (
    <AsmHomeSection title="Assigned Territory">
      {areas.length === 0 ? <Text style={styles.muted}>No areas assigned</Text> : null}
      {areas.map((area, index) => (
        <View key={area.id} style={[styles.areaRow, index > 0 && styles.divider]}>
          <Ionicons name="location-outline" size={16} color={colors.goldText} />
          <View style={styles.flex}>
            <Text style={styles.areaText} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
              <Text style={styles.areaCode}>{area.code}</Text>
              {` · ${area.name}`}
            </Text>
            {area.zone_name ? (
              <Text style={styles.muted} numberOfLines={1}>
                {area.zone_name}
              </Text>
            ) : null}
          </View>
        </View>
      ))}
      <View style={styles.tiles}>
        <CountTile icon="medkit-outline" label="Active Doctors" value={counts.doctors_count} />
        <CountTile icon="storefront-outline" label="Active Chemists" value={counts.chemists_count} />
      </View>
    </AsmHomeSection>
  );
}

function CountTile({ icon, label, value }: { icon: keyof typeof Ionicons.glyphMap; label: string; value: number }) {
  return (
    <View style={styles.tile} accessible accessibilityLabel={`${label}: ${value}`}>
      <Ionicons name={icon} size={18} color={colors.goldText} />
      <Text style={styles.tileValue} numberOfLines={1} adjustsFontSizeToFit maxFontSizeMultiplier={fontScale.kpi}>
        {value}
      </Text>
      <Text style={styles.tileLabel} numberOfLines={1} maxFontSizeMultiplier={fontScale.kpi}>
        {label}
      </Text>
    </View>
  );
}

function ContactCard({ profile }: { profile: MrProfileResponse }) {
  const openUrl = useOpenUrl();
  const { mr } = profile;
  const telUrl = formatTelUrl(mr.phone);
  const mailUrl = formatMailtoUrl(mr.email);
  return (
    <AsmHomeSection title="Contact & Details" cardStyle={styles.contactCard}>
      <DetailRow icon="call-outline" label="Phone" value={mr.phone.trim() || "—"} onPress={telUrl ? () => void openUrl(telUrl, "a phone call") : undefined} />
      <DetailRow icon="mail-outline" label="Email" value={mr.email.trim() || "—"} onPress={mailUrl ? () => void openUrl(mailUrl, "email") : undefined} divider />
      <DetailRow icon="id-card-outline" label="Employee ID" value={mr.employee_code ?? "—"} divider />
      <DetailRow icon="calendar-outline" label="Joined" value={formatJoinedDate(mr.created_at)} divider />
    </AsmHomeSection>
  );
}

function DetailRow({
  icon,
  label,
  value,
  onPress,
  divider = false,
}: {
  icon: keyof typeof Ionicons.glyphMap;
  label: string;
  value: string;
  onPress?: () => void;
  divider?: boolean;
}) {
  const body = (
    <>
      <Ionicons name={icon} size={16} color={colors.textMuted} />
      <View style={styles.flex}>
        <Text style={styles.detailLabel} maxFontSizeMultiplier={fontScale.header}>
          {label}
        </Text>
        <Text style={[styles.detailValue, onPress && styles.detailLink]} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
          {value}
        </Text>
      </View>
      {onPress ? <Ionicons name="open-outline" size={16} color={colors.goldText} /> : null}
    </>
  );
  if (!onPress) {
    return (
      <View style={[styles.detailRow, divider && styles.divider]} accessible accessibilityLabel={`${label}: ${value}`}>
        {body}
      </View>
    );
  }
  return (
    <PressableScale accessibilityRole="link" accessibilityLabel={`${label}: ${value}`} onPress={onPress} style={[styles.detailRow, divider && styles.divider]}>
      {body}
    </PressableScale>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, minWidth: 0 },
  spinner: { marginVertical: spacing.xl },
  manage: { width: touchTarget.min, height: touchTarget.min, alignItems: "center", justifyContent: "center", marginRight: -spacing.xs },
  readOnly: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: spacing.xs },
  card: {
    padding: spacing.md,
    gap: spacing.md,
    borderRadius: radii.lg,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.borderCardWarm,
    ...shadows.card,
  },
  errorCard: {
    alignItems: "center",
    gap: spacing.sm,
    padding: spacing.lg,
    borderRadius: radii.lg,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.borderCardWarm,
    ...shadows.card,
  },
  errorTitle: { ...typography.heading, color: colors.text, textAlign: "center" },
  errorMessage: { ...typography.body, color: colors.textSecondary, textAlign: "center" },
  heroTop: { flexDirection: "row", alignItems: "center", gap: spacing.md },
  avatar: {
    width: AVATAR_SIZE,
    height: AVATAR_SIZE,
    borderRadius: radii.pill,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.goldBadge,
    borderWidth: 1,
    borderColor: colors.goldBorder,
  },
  initials: { ...typography.title, color: colors.goldText },
  identity: { flex: 1, minWidth: 0, gap: spacing.xxs },
  name: { ...typography.title, color: colors.text },
  metaRow: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: spacing.xs },
  code: { ...typography.label, ...tabularNums, color: colors.textSecondary },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: spacing.xs },
  chip: {
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xxs,
    borderRadius: radii.pill,
    backgroundColor: colors.sectionSheet,
    borderWidth: 1,
    borderColor: colors.borderWarm,
  },
  chipText: { ...typography.label, ...tabularNums, color: colors.textSecondary },
  muted: { ...typography.caption, color: colors.textMuted },
  quickActions: { flexDirection: "row", gap: spacing.xs },
  quickAction: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    minHeight: touchTarget.min,
    paddingHorizontal: spacing.xs,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.goldBorder,
    backgroundColor: colors.goldBadge,
  },
  quickActionDisabled: { borderColor: colors.border, backgroundColor: colors.surfaceMuted },
  quickLabel: { ...typography.label, fontSize: 13, color: colors.text },
  quickLabelDisabled: { color: colors.textMuted },
  areaRow: { flexDirection: "row", alignItems: "center", gap: spacing.sm, paddingVertical: spacing.xxs },
  divider: { borderTopWidth: 1, borderTopColor: colors.hairlineWarm },
  areaText: { ...typography.body, color: colors.textSecondary },
  areaCode: { ...typography.bodyStrong, ...tabularNums, color: colors.text },
  tiles: { flexDirection: "row", gap: spacing.xs },
  tile: {
    flex: 1,
    minWidth: 0,
    gap: 2,
    padding: spacing.sm,
    borderRadius: radii.md,
    backgroundColor: colors.sectionSheet,
    borderWidth: 1,
    borderColor: colors.borderWarm,
  },
  tileValue: { ...typography.kpi, color: colors.text },
  tileLabel: { ...typography.caption, color: colors.textSecondary },
  eodSummary: { ...typography.body, ...tabularNums, color: colors.textSecondary },
  contactCard: { paddingVertical: spacing.xxs, gap: 0 },
  detailRow: { flexDirection: "row", alignItems: "center", gap: spacing.sm, minHeight: touchTarget.min + spacing.xs, paddingVertical: spacing.xxs },
  detailLabel: { ...typography.micro, color: colors.textMuted },
  detailValue: { ...typography.bodyStrong, ...tabularNums, color: colors.text },
  detailLink: { color: colors.goldText },
});

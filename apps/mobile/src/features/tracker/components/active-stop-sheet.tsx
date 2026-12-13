import Ionicons from "@expo/vector-icons/Ionicons";
import type { ReactNode } from "react";
import { Linking, StyleSheet, Text, View } from "react-native";
import { Button } from "../../../components/button";
import { useSinglePress } from "../../../hooks/use-single-press";
import { colors, fontScale, radii, spacing, tabularNums, typography } from "../../../theme/tokens";
import { directionsUrl, type ActiveStopView, type LiveRouteViewModel, type RouteSummaryCounts } from "../view-models";
import { DraggableSheet } from "./draggable-sheet";
import { FieldIconButton } from "./field-icon-button";
import { RevisitSkippedBody, RevisitSkippedHeader } from "./revisit-skipped-panel";
import { AllStopsDonePanel, RouteEndedPanel } from "./route-ended-card";
import { TrackerPill } from "./tracker-pill";

type Props = {
  vm: LiveRouteViewModel;
  summary: RouteSummaryCounts;
  expanded: boolean;
  onExpandedChange: (expanded: boolean) => void;
  onCollapsedHeightChange: (height: number) => void;
  onVisitComplete: () => void;
  onDivert: () => void;
  onOpenStops: () => void;
  onAddStop: () => void;
  onEndRoute: () => void;
  onGo: (stopId: string, label: string) => unknown;
  onHome: () => void;
};

/**
 * The Live Route bottom sheet for every sheet mode: the armed stop (collapsed: name, distance and one action row;
 * expanded: everyone at the stop) · skipped stops to revisit · all visits done · the ended route.
 */
export function ActiveStopSheet(props: Props) {
  const { expanded, onExpandedChange, onCollapsedHeightChange } = props;
  const sheet = sheetContent(props);
  return <DraggableSheet expanded={expanded} onExpandedChange={onExpandedChange} onCollapsedHeightChange={onCollapsedHeightChange} {...sheet} />;
}

function sheetContent(props: Props): { header: ReactNode; body: ReactNode | null } {
  const { vm } = props;
  switch (vm.sheetMode) {
    case "ENDED":
      return { header: <RouteEndedPanel counts={props.summary} onHome={props.onHome} />, body: null };
    case "ALL_DONE":
      return { header: <AllStopsDonePanel onEndRoute={props.onEndRoute} onAddStop={props.onAddStop} />, body: null };
    case "REVISIT_SKIPPED": {
      const rest = vm.revisitStops.slice(1);
      return {
        header: <RevisitSkippedHeader rows={vm.revisitStops} onGo={props.onGo} onAddStop={props.onAddStop} onEndRoute={props.onEndRoute} />,
        body: rest.length > 0 ? <RevisitSkippedBody rows={rest} onGo={props.onGo} /> : null,
      };
    }
    case "ACTIVE_STOP":
      if (!vm.activeStop) return { header: null, body: null };
      return {
        header: (
          <ActiveStopHeader
            stop={vm.activeStop}
            visitCompleteEnabled={vm.visitCompleteEnabled}
            visitCompleteLabel={vm.visitCompleteLabel}
            divertEnabled={vm.divertEnabled}
            onVisitComplete={props.onVisitComplete}
            onDivert={props.onDivert}
          />
        ),
        body: <ActiveStopDetails stop={vm.activeStop} onOpenStops={props.onOpenStops} onAddStop={props.onAddStop} />,
      };
  }
}

type HeaderProps = {
  stop: ActiveStopView;
  visitCompleteEnabled: boolean;
  visitCompleteLabel: string;
  divertEnabled: boolean;
  onVisitComplete: () => void;
  onDivert: () => void;
};

/** Collapsed sheet: who, how far, which stop, then Visit Complete · Directions · Divert in one thumb-zone row. */
function ActiveStopHeader({ stop, visitCompleteEnabled, visitCompleteLabel, divertEnabled, onVisitComplete, onDivert }: HeaderProps) {
  const openVisit = useSinglePress(onVisitComplete);
  const openDirections = () => {
    if (stop.directions) void Linking.openURL(directionsUrl(stop.directions)).catch(() => undefined);
  };

  return (
    <View style={styles.header}>
      <View style={styles.titleRow}>
        <View style={styles.titleBlock}>
          <Text style={[styles.eyebrow, stop.arrived ? styles.eyebrowArrived : styles.eyebrowDriving]} maxFontSizeMultiplier={fontScale.header}>
            {stop.arrived ? "Arrived" : "Heading to"}
          </Text>
          <Text style={styles.title} numberOfLines={1} accessibilityRole="header" maxFontSizeMultiplier={fontScale.header}>
            {stop.title}
          </Text>
          {stop.distanceLabel ? (
            <Text style={styles.distance} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
              {stop.distanceLabel}
            </Text>
          ) : null}
        </View>
        <View style={[styles.progress, stop.isAdHoc && styles.progressAdHoc]}>
          <Text style={[styles.progressText, stop.isAdHoc && styles.progressTextAdHoc]} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
            {stop.progressLabel}
          </Text>
        </View>
      </View>

      <View style={styles.actions}>
        <Button
          label={visitCompleteLabel}
          variant="field"
          dense
          leadingIcon={visitCompleteEnabled ? "checkmark-done-outline" : "lock-closed-outline"}
          disabled={!visitCompleteEnabled}
          onPress={openVisit}
          containerStyle={styles.flex}
          accessibilityHint={visitCompleteEnabled ? "Opens the check-in hub for everyone at this stop" : undefined}
        />
        <FieldIconButton icon="navigate-outline" label={`Directions to ${stop.title}`} emphasis disabled={!stop.directions} onPress={openDirections} />
        <FieldIconButton icon="swap-horizontal-outline" label="Divert stop" disabled={!divertEnabled} onPress={onDivert} />
      </View>
    </View>
  );
}

/** Expanded sheet: every doctor / chemist at the stop with their own status, the facility, pin types and quick links. */
function ActiveStopDetails({ stop, onOpenStops, onAddStop }: { stop: ActiveStopView; onOpenStops: () => void; onAddStop: () => void }) {
  const openStops = useSinglePress(onOpenStops);
  const addStop = useSinglePress(onAddStop);
  const place = [stop.facility, stop.address].filter((part, index, parts): part is string => !!part && parts.indexOf(part) === index).join(" · ");

  return (
    <View style={styles.details}>
      <Text style={styles.section} maxFontSizeMultiplier={fontScale.header}>
        At this stop
      </Text>
      <View style={styles.entities}>
        {stop.entities.map((entity) => (
          <View key={entity.entityId} style={styles.entityRow}>
            <View style={[styles.entityIcon, entity.resolved && styles.entityIconDone]}>
              <Ionicons
                name={entity.resolved ? "checkmark" : entity.isChemist ? "storefront-outline" : "medkit-outline"}
                size={16}
                color={entity.resolved ? colors.status.success.fg : colors.field.primary}
              />
            </View>
            <View style={styles.entityText}>
              <Text style={styles.entityName} numberOfLines={1}>
                {entity.name}
              </Text>
              <Text style={styles.entityMeta} numberOfLines={1}>
                {[entity.typeLabel, entity.facility].filter(Boolean).join(" · ")}
              </Text>
            </View>
            <TrackerPill label={entity.status.label} tone={entity.status.tone} />
          </View>
        ))}
      </View>

      {place ? <InfoLine icon="business-outline" text={place} /> : null}
      <InfoLine icon="location-outline" text={stop.pinTypes} />

      <View style={styles.links}>
        <Button label="Today's Stops" variant="tint" leadingIcon="list-outline" onPress={openStops} containerStyle={styles.flex} dense />
        <Button label="Add Stop" variant="tint" leadingIcon="add" onPress={addStop} containerStyle={styles.flex} dense />
      </View>
    </View>
  );
}

function InfoLine({ icon, text }: { icon: keyof typeof Ionicons.glyphMap; text: string }) {
  return (
    <View style={styles.info}>
      <Ionicons name={icon} size={16} color={colors.field.bronze} />
      <Text style={styles.infoText} numberOfLines={2}>
        {text}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  header: { gap: spacing.sm },
  titleRow: { flexDirection: "row", alignItems: "flex-start", gap: spacing.sm },
  titleBlock: { flex: 1, minWidth: 0 },
  eyebrow: { ...typography.eyebrow },
  eyebrowArrived: { color: colors.field.primary },
  eyebrowDriving: { color: colors.field.bronze },
  title: { ...typography.title, color: colors.text },
  distance: { ...typography.caption, ...tabularNums, color: colors.textSecondary },
  progress: {
    marginTop: spacing.xxs,
    height: 26,
    paddingHorizontal: 10,
    borderRadius: radii.pill,
    justifyContent: "center",
    backgroundColor: colors.field.control,
    borderWidth: 1,
    borderColor: colors.field.controlBorder,
  },
  progressAdHoc: { backgroundColor: colors.status.info.bg, borderColor: colors.status.info.border },
  progressText: { ...typography.micro, ...tabularNums, color: colors.field.bronze },
  progressTextAdHoc: { color: colors.status.info.fg },
  actions: { flexDirection: "row", alignItems: "center", gap: spacing.xs },
  details: { gap: spacing.sm },
  section: { ...typography.eyebrow, color: colors.textMuted },
  entities: { gap: spacing.xs },
  entityRow: { flexDirection: "row", alignItems: "center", gap: spacing.xs },
  entityIcon: {
    width: 32,
    height: 32,
    borderRadius: radii.pill,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.field.primaryTint,
  },
  entityIconDone: { backgroundColor: colors.status.success.bg },
  entityText: { flex: 1, minWidth: 0 },
  entityName: { ...typography.bodyStrong, color: colors.text },
  entityMeta: { ...typography.caption, color: colors.textMuted },
  info: { flexDirection: "row", alignItems: "flex-start", gap: spacing.xs },
  infoText: { ...typography.body, color: colors.textSecondary, flex: 1 },
  links: { flexDirection: "row", gap: spacing.xs, marginTop: spacing.xxs },
});

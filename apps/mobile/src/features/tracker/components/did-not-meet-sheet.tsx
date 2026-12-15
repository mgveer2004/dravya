import {
  DID_NOT_MEET_NOTE_MAX_LENGTH,
  DID_NOT_MEET_REASON_CODES,
  type DidNotMeetCategory,
  type DidNotMeetDetails,
} from "@dravya/shared";
import { useRef, useState } from "react";
import { ScrollView, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { Banner } from "../../../components/banner";
import { TextField } from "../../../components/text-field";
import { colors, getScreenPadding, spacing, typography } from "../../../theme/tokens";
import { ChoiceChips, SectionCard, StickyFooter, VISIT_CANVAS, VISIT_MUTED_SLATE } from "../../visits/components/visit-form-ui";
import { buildValidatedDidNotMeetPayload } from "../../visits/execution-engine";
import type { PassedSniperRun } from "../submit-visit";
import type { HubRow } from "../view-models";
import { SniperSubmitPanel } from "./sniper-submit-panel";

type ReasonCode = (typeof DID_NOT_MEET_REASON_CODES)[number] | "BUSY_REFUSED";
type ReasonChoice = { code: ReasonCode; label: string; category: DidNotMeetCategory };

function reason(code: ReasonCode, label: string, category: DidNotMeetCategory): ReasonChoice {
  return { code, label, category };
}

const DOCTOR_GROUPS: { title: string; caption?: string; choices: ReasonChoice[] }[] = [
  {
    title: "Unavailable",
    caption: "The visit stage stays paused.",
    choices: [
      reason("DOCTOR_IN_SURGERY", "Doctor in Surgery", "NOT_AVAILABLE"),
      reason("ON_LEAVE", "On Leave", "NOT_AVAILABLE"),
      reason("CLINIC_CLOSED", "Clinic Closed", "NOT_AVAILABLE"),
      reason("EMERGENCY", "Emergency", "NOT_AVAILABLE"),
    ],
  },
  {
    title: "Staff / Refusal",
    caption: "A refusal is logged and does not advance the visit stage.",
    choices: [
      reason("MET_STAFF_ONLY", "Met Staff / Reception Only", "MET_STAFF_ONLY"),
      reason("DOCTOR_REFUSED", "Doctor Refused to Meet", "REFUSED_TO_MEET"),
    ],
  },
  {
    title: "Other",
    choices: [reason("OTHER", "Other", "NOT_AVAILABLE")],
  },
];

const CHEMIST_CHOICES: ReasonChoice[] = [
  reason("SHOP_CLOSED", "Shop Closed", "NOT_AVAILABLE"),
  reason("OWNER_AWAY", "Owner / Pharmacist Away", "NOT_AVAILABLE"),
  reason("BUSY_REFUSED", "Busy / Refused", "NOT_AVAILABLE"),
  reason("OTHER", "Other", "NOT_AVAILABLE"),
];

type Props = {
  row: HubRow;
  onCommit: (run: PassedSniperRun, details: DidNotMeetDetails) => Promise<void>;
  onBusyChange: (busy: boolean) => void;
  onDone: () => void;
};

/** Did Not Meet page: grouped reason cards on the soft canvas, optional note, and pinned Sniper Ping footer. */
export function DidNotMeetSheet({ row, onCommit, onBusyChange, onDone }: Props) {
  const { width } = useWindowDimensions();
  const gutter = getScreenPadding(width);
  const [choice, setChoice] = useState<ReasonCode | null>(null);
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const pending = useRef<DidNotMeetDetails | null>(null);
  const groups = row.isChemist ? [{ title: "Why couldn't you meet?", choices: CHEMIST_CHOICES }] : DOCTOR_GROUPS;
  const selected =
    (row.isChemist ? CHEMIST_CHOICES : DOCTOR_GROUPS.flatMap((group) => group.choices)).find((item) => item.code === choice) ??
    null;

  const beforePing = () => {
    if (!selected) {
      setError("Pick a reason.");
      pending.current = null;
      return false;
    }
    const trimmed = note.trim();
    const built = buildValidatedDidNotMeetPayload({
      category: selected.category,
      reasonCode: selected.code,
      ...(trimmed ? { note: trimmed } : {}),
    });
    if (!built.ok) {
      const noteIssue = built.errors.find((issue) => issue.path === "note" || issue.path.endsWith(".note"));
      setError(noteIssue?.message ?? built.errors[0]?.message ?? "Check the reason.");
      pending.current = null;
      return false;
    }
    setError(null);
    pending.current = built.payload;
    return true;
  };

  const noteError = error && error !== "Pick a reason." ? error : null;

  return (
    <View style={styles.root} pointerEvents={busy ? "none" : "auto"}>
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={[styles.scrollContent, { paddingHorizontal: gutter }]}
        keyboardShouldPersistTaps="handled"
        automaticallyAdjustKeyboardInsets
        showsVerticalScrollIndicator={false}
      >
        {error === "Pick a reason." ? <Banner tone="danger" message={error} /> : null}
        {groups.map((group) => {
          const current = group.choices.find((item) => item.code === choice)?.code ?? null;
          return (
            <SectionCard key={group.title} title={group.title}>
              <ChoiceChips
                label=""
                options={group.choices.map((item) => ({ value: item.code, label: item.label }))}
                value={current}
                onChange={(code) => {
                  if (code) {
                    setChoice(code);
                    setError(null);
                  }
                }}
              />
              {"caption" in group && group.caption ? <Text style={styles.caption}>{group.caption}</Text> : null}
            </SectionCard>
          );
        })}
        <SectionCard>
          <TextField
            label={choice === "OTHER" ? "Brief reason *" : "Quick note (optional)"}
            value={note}
            onChangeText={(text) => setNote(text.slice(0, DID_NOT_MEET_NOTE_MAX_LENGTH))}
            maxLength={DID_NOT_MEET_NOTE_MAX_LENGTH}
            placeholder={choice === "OTHER" ? "At least 3 characters" : "Optional"}
            error={noteError}
          />
          <Text style={styles.counter}>
            {note.length}/{DID_NOT_MEET_NOTE_MAX_LENGTH}
          </Text>
        </SectionCard>
      </ScrollView>

      <StickyFooter>
        <SniperSubmitPanel
          pinId={row.pinId}
          entityId={row.entityId}
          purpose="DID_NOT_MEET"
          submitLabel="Submit Did Not Meet"
          beforePing={beforePing}
          onPassed={async (run) => {
            const details = pending.current;
            if (!details) throw new Error("Did Not Meet was not validated");
            await onCommit(run, details);
          }}
          onBusyChange={(next) => {
            setBusy(next);
            onBusyChange(next);
          }}
          onDone={onDone}
        />
      </StickyFooter>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flexShrink: 1, backgroundColor: VISIT_CANVAS },
  scroll: { flexGrow: 0, flexShrink: 1, backgroundColor: VISIT_CANVAS },
  scrollContent: { gap: 12, paddingTop: spacing.sm, paddingBottom: spacing.md },
  caption: { ...typography.caption, color: VISIT_MUTED_SLATE },
  counter: { ...typography.caption, color: colors.textMuted, textAlign: "right", marginTop: -spacing.xs },
});

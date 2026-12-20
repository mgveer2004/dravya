import type { ChemistAuditExecution, DoctorVisitExecution } from "@dravya/shared";
import { memo } from "react";
import { ChemistAuditForm } from "../../visits/components/ChemistAuditForm";
import { DoctorVisitForm } from "../../visits/components/DoctorVisitForm";
import type { VisitSheetChrome } from "../../visits/components/visit-form-ui";
import type { PassedSniperRun } from "../submit-visit";
import type { HubRow } from "../view-models";

type LinkedDoctor = { id: string; name: string };

type Props = {
  row: HubRow;
  routePlanId: string;
  subjectId: string | null;
  arrivedAtMs: number | null;
  watermarkDistanceM: number | null;
  jointVisit: boolean;
  isLinkedChemist: boolean;
  stopDoctors: readonly LinkedDoctor[];
  onCommitDoctor: (run: PassedSniperRun, payload: DoctorVisitExecution) => Promise<void>;
  onCommitChemist: (run: PassedSniperRun, payload: ChemistAuditExecution) => Promise<void>;
  onBusyChange: (busy: boolean) => void;
  onChromeChange?: (chrome: VisitSheetChrome) => void;
  onDone: () => void;
};

/**
 * Log Visit page of the Modal Hub. The doctor form and the chemist audit each own their draft, validation,
 * scroll body, sticky footer, and Sniper Ping. `row.entityId` is the route-plan target id the draft is saved under.
 */
export const VisitCheckInSheet = memo(function VisitCheckInSheet({
  row,
  routePlanId,
  subjectId,
  arrivedAtMs,
  watermarkDistanceM,
  jointVisit,
  isLinkedChemist,
  stopDoctors,
  onCommitDoctor,
  onCommitChemist,
  onBusyChange,
  onChromeChange,
  onDone,
}: Props) {
  const resolvedWatermarkM = watermarkDistanceM ?? row.watermarkDistanceM;

  if (row.isChemist) {
    return (
      <ChemistAuditForm
        key={row.entityId}
        routePlanId={routePlanId}
        entityId={row.entityId}
        subjectId={subjectId}
        chemistName={row.name}
        pinId={row.pinId}
        arrivedAtMs={arrivedAtMs}
        watermarkDistanceM={resolvedWatermarkM}
        jointVisit={jointVisit}
        isLinkedChemist={isLinkedChemist}
        stopDoctors={stopDoctors}
        onCommit={onCommitChemist}
        onBusyChange={onBusyChange}
        onChromeChange={onChromeChange}
        onDone={onDone}
      />
    );
  }
  return (
    <DoctorVisitForm
      key={row.entityId}
      routePlanId={routePlanId}
      entityId={row.entityId}
      subjectId={subjectId}
      doctorName={row.name}
      clinicName={row.facility}
      arrivedAtMs={arrivedAtMs}
      watermarkDistanceM={resolvedWatermarkM}
      jointVisit={jointVisit}
      pinId={row.pinId}
      onCommit={onCommitDoctor}
      onBusyChange={onBusyChange}
      onChromeChange={onChromeChange}
      onDone={onDone}
    />
  );
});

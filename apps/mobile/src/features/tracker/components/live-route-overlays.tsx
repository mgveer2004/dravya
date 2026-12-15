import type { RoutePlan } from "../../../api/read-models";
import { trackerRuntime } from "../../../services/runtime";
import type { TrackerConfig } from "../config";
import type { TrackerState } from "../types";
import { buildDivertTargetOptions, buildEndRouteSummary, buildStopAdvanceMessage, type LiveRouteViewModel } from "../view-models";
import { AdHocStopSheet } from "./ad-hoc-stop-sheet";
import { EndRouteModal } from "./end-route-modal";
import { FormalDivertSheet } from "./formal-divert-sheet";
import { ModalHubSheet } from "./modal-hub-sheet";
import { StopsOverviewSheet } from "./stops-overview-sheet";

export type LiveRouteOverlay =
  | { kind: "HUB" }
  | { kind: "DIVERT"; stopId: string; label: string }
  | { kind: "STOPS" }
  | { kind: "AD_HOC" }
  | { kind: "END" };

type Props = {
  overlay: LiveRouteOverlay | null;
  state: TrackerState;
  config: TrackerConfig;
  nowMonotonicMs: number;
  plan: RoutePlan | null;
  vm: LiveRouteViewModel;
  onOpen: (overlay: LiveRouteOverlay) => void;
  onClose: () => void;
  onCloseWithMessage: (message: string | null) => void;
  /** End Route succeeded, or the route was already ended: leave the map. */
  onEndedRoute: () => void;
  /** GO: arms the stop, closes the open sheet and toasts `Heading to …`; reports its own failure. */
  onGo: (stopId: string, label: string) => Promise<void>;
};

/** The one sheet / modal open over Live Route at a time (each mounted only while open). */
export function LiveRouteOverlays({ overlay, state, config, nowMonotonicMs, plan, vm, onOpen, onClose, onCloseWithMessage, onEndedRoute, onGo }: Props) {
  if (!overlay) return null;
  const tracking = state.status === "TRACKING";

  switch (overlay.kind) {
    case "HUB":
      return <ModalHubSheet state={state} config={config} nowMonotonicMs={nowMonotonicMs} plan={plan} onClose={onClose} onStopFinished={onCloseWithMessage} />;
    case "DIVERT":
      return (
        <FormalDivertSheet
          stopLabel={overlay.label}
          targets={buildDivertTargetOptions(state, plan)}
          onSubmit={(reason, nextStopId) => trackerRuntime.divertStop(reason, nextStopId)}
          onClose={onClose}
          onDiverted={() => onCloseWithMessage(buildStopAdvanceMessage(trackerRuntime.getSnapshot().state, overlay.stopId, plan))}
        />
      );
    case "STOPS":
      return (
        <StopsOverviewSheet
          stops={vm.stops}
          switchLockReason={vm.switchLockReason}
          onGo={tracking ? onGo : undefined}
          onAddStop={tracking ? () => onOpen({ kind: "AD_HOC" }) : undefined}
          onClose={onClose}
        />
      );
    case "AD_HOC":
      return (
        <AdHocStopSheet
          state={state}
          from={vm.userFix}
          onAdd={(entity, areaIds, activateNow) => trackerRuntime.addAdHocStop({ entity, areaIds }, { activateNow })}
          onAdded={onCloseWithMessage}
          onRevisit={onGo}
          onClose={onClose}
        />
      );
    case "END":
      return <EndRouteModal counts={buildEndRouteSummary(state)} onCancel={onClose} onConfirm={(eodNote) => trackerRuntime.endRoute(eodNote)} onEnded={onEndedRoute} />;
  }
}

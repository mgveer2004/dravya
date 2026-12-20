import { memo, useEffect, useState } from "react";
import type { RoutePlan } from "../../../api/read-models";
import type { TrackerConfig } from "../config";
import { expoDeviceClock } from "../expo-adapters";
import type { TrackerState } from "../types";
import { buildModalHubViewModel, type HubRow } from "../view-models";
import { HubEntityRow } from "./hub-entity-row";

const COUNTDOWN_TICK_MS = 1000;

type Props = {
  state: TrackerState;
  config: TrackerConfig;
  plan: RoutePlan | null;
  onLogVisit: (row: HubRow) => void;
  onDidNotMeet: (row: HubRow) => void;
};

/**
 * The Modal Hub's doctor / chemist rows. While a doorstep countdown runs, only this list re-renders once a second; the
 * hub sheet, the map and Home underneath stay still until the tracker publishes a real change.
 */
export const HubEntityList = memo(function HubEntityList({ state, config, plan, onLogVisit, onDidNotMeet }: Props) {
  const [, setTick] = useState(0);
  const rows = buildModalHubViewModel(state, config, expoDeviceClock.now().monotonicMs, plan).rows;
  const counting = rows.some((row) => row.state === "DWELLING");

  useEffect(() => {
    if (!counting) return;
    const timer = setInterval(() => setTick((tick) => tick + 1), COUNTDOWN_TICK_MS);
    return () => clearInterval(timer);
  }, [counting]);

  return rows.map((row) => <HubEntityRow key={row.entityId} row={row} onLogVisit={onLogVisit} onDidNotMeet={onDidNotMeet} />);
});

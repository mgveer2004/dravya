import { useEffect } from "react";
import { autoSelectArea, type TerritorySelection, type TerritoryTree } from "../territory-picker";

/** Once the tree is loaded, locks a single Area, derives State + City from the chosen Area, and pre-picks a lone Micro-Area. */
export function useInitialTerritory(tree: TerritoryTree, selection: TerritorySelection, setSelection: (next: TerritorySelection) => void): void {
  useEffect(() => {
    if (tree.areas.length === 0) return;
    const next = autoSelectArea(tree, selection);
    if (next.stateId !== selection.stateId || next.cityId !== selection.cityId || next.areaId !== selection.areaId || next.microAreaId !== selection.microAreaId) {
      setSelection(next);
    }
  }, [tree, selection, setSelection]);
}

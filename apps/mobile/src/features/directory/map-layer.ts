import { DRAVYA_CLEAN_MAP_STYLE, type MapStyleRule } from "./map-style";

/**
 * Base layer of the Territory and Live Route maps: satellite imagery with road and place names (`hybrid`, the
 * default, matching the Add Doctor / Add Chemist pin preview) or Dravya's clean road map (`standard`).
 */
export type MapLayer = "hybrid" | "standard";

export const DEFAULT_MAP_LAYER: MapLayer = "hybrid";

export const nextMapLayer = (layer: MapLayer): MapLayer => (layer === "hybrid" ? "standard" : "hybrid");

export const MAP_LAYER_LABEL: Readonly<Record<MapLayer, string>> = { hybrid: "Satellite", standard: "Standard" };

const NO_STYLE: readonly MapStyleRule[] = [];

/**
 * The clean style only suits road tiles: over satellite imagery its road / landscape fills would paint the photo, so
 * hybrid gets an empty style (which also resets a previously applied one on Android).
 */
export const mapStyleFor = (layer: MapLayer): MapStyleRule[] => [...(layer === "standard" ? DRAVYA_CLEAN_MAP_STYLE : NO_STYLE)];

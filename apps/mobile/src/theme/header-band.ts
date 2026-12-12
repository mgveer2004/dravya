/**
 * Pure geometry for the MR Home luminous glow (no gradient library). Two combined layers:
 *   A. a 24-slice vertical dissolve from warm champagne gold at the top to fully transparent porcelain at the bottom,
 *      so there is no hard bottom edge anywhere;
 *   B. soft radial auras behind the top-left and upper-right, each built from concentric translucent circles so their
 *      edges never read as outlines.
 */

/** Share of the viewport height the glow spans, from the very top edge of the screen (MR Home). */
export const GLOW_VIEWPORT_FRACTION = 0.72;

/**
 * Directory, profiles and Add screens: the same glow, reaching a little less far so dense lists and forms read on the
 * crisp #F8F9FB canvas below the header.
 */
export const SCREEN_GLOW_VIEWPORT_FRACTION = 0.56;

/** Slices in the vertical dissolve. */
export const GLOW_SLICES = 24;

/** Fallback height before the viewport has been measured. */
export const HEADER_BAND_FALLBACK_HEIGHT = 520;

/** Glow height in dp for a viewport height. Never negative or NaN. */
export function getGlowHeight(viewportHeight: number, fraction: number = GLOW_VIEWPORT_FRACTION): number {
  if (!Number.isFinite(viewportHeight) || viewportHeight <= 0) return Math.round(HEADER_BAND_FALLBACK_HEIGHT * (fraction / GLOW_VIEWPORT_FRACTION));
  return Math.round(viewportHeight * fraction);
}

type Rgba = readonly [number, number, number, number];
type Keyframe = { slice: number; color: Rgba };

/** Anchor colors of the dissolve: top glow, behind the hero card, behind the upcoming row / KPI tops, fully clear. */
export const GLOW_KEYFRAMES: readonly Keyframe[] = [
  { slice: 0, color: [255, 236, 173, 0.88] },
  { slice: 8, color: [255, 241, 196, 0.56] },
  { slice: 15, color: [255, 246, 218, 0.24] },
  { slice: 23, color: [250, 249, 246, 0] },
];

const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;

const toRgba = ([r, g, b, a]: Rgba): string => `rgba(${r}, ${g}, ${b}, ${a})`;

/** `count` rgba strings, linearly interpolated between the keyframes (keyframe slices scale with `count`). */
export function buildGlowSlices(count: number = GLOW_SLICES): string[] {
  const total = Math.max(1, Math.floor(count));
  const lastSlice = GLOW_SLICES - 1;
  const slices: string[] = [];
  for (let i = 0; i < total; i += 1) {
    const position = total === 1 ? 0 : (i / (total - 1)) * lastSlice;
    let upperIndex = GLOW_KEYFRAMES.findIndex((k) => k.slice >= position);
    if (upperIndex === -1) upperIndex = GLOW_KEYFRAMES.length - 1;
    const upper = GLOW_KEYFRAMES[upperIndex] as Keyframe;
    const lower = (GLOW_KEYFRAMES[Math.max(0, upperIndex - 1)] ?? upper) as Keyframe;
    const span = upper.slice - lower.slice;
    const t = span === 0 ? 0 : (position - lower.slice) / span;
    const color = [0, 1, 2, 3].map((c) => lerp(lower.color[c] as number, upper.color[c] as number, t));
    slices.push(toRgba([Math.round(color[0] as number), Math.round(color[1] as number), Math.round(color[2] as number), Math.round((color[3] as number) * 1000) / 1000]));
  }
  return slices;
}

export type AuraRing = { size: number; left: number; top: number; backgroundColor: string };

/** Concentric rings per aura; the stacked alphas add up to the aura's nominal alpha at its center. */
export const AURA_RINGS = 6;

type AuraSpec = { rgb: readonly [number, number, number]; alpha: number; sizeFraction: number; centerX: number; centerY: number };

/** Top-left (logo / greeting) and upper-right (area pill) auras. `centerX` is a fraction of width, `centerY` of dp. */
export const AURA_SPECS: readonly AuraSpec[] = [
  { rgb: [255, 226, 138], alpha: 0.3, sizeFraction: 1.05, centerX: 0.1, centerY: 70 },
  { rgb: [255, 238, 182], alpha: 0.38, sizeFraction: 0.95, centerX: 0.92, centerY: 110 },
];

/** Concentric circles for every aura (outermost first) in glow-local coordinates. */
export function buildAuraRings(containerWidth: number): AuraRing[] {
  const width = Math.max(0, containerWidth);
  const rings: AuraRing[] = [];
  for (const spec of AURA_SPECS) {
    const full = width * spec.sizeFraction;
    // Per-ring alpha so that AURA_RINGS stacked layers composite to `spec.alpha` at the center.
    const ringAlpha = Math.round((1 - Math.pow(1 - spec.alpha, 1 / AURA_RINGS)) * 1000) / 1000;
    for (let i = 0; i < AURA_RINGS; i += 1) {
      const size = full * (1 - (i / AURA_RINGS) * 0.85);
      rings.push({
        size,
        left: width * spec.centerX - size / 2,
        top: spec.centerY - size / 2,
        backgroundColor: `rgba(${spec.rgb[0]}, ${spec.rgb[1]}, ${spec.rgb[2]}, ${ringAlpha})`,
      });
    }
  }
  return rings;
}

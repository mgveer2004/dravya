/**
 * Pure geometry for the ambient champagne glow. React Native has no gradients without a native module, so the glow
 * is a stack of concentric, very faint ellipses: each layer alone is almost invisible and together they fall off
 * smoothly toward the edges with no visible box.
 */

export type GlowLayer = {
  width: number;
  height: number;
  /** Offset from the top of the glow container (negative: the ellipse centre sits above the screen edge). */
  top: number;
  /** Horizontal offset so every layer stays centred on `containerWidth`. */
  left: number;
  opacity: number;
  /** True for the inner (warmer) layers. */
  warm: boolean;
};

export const GLOW_LAYER_COUNT = 14;
export const GLOW_LAYER_OPACITY = 0.07;
/** Outer ellipse is wider than the screen so its left / right edges are never visible. */
export const GLOW_WIDTH_FACTOR = 1.7;
export const GLOW_HEIGHT = 340;

export function buildGlowLayers(
  containerWidth: number,
  glowHeight: number = GLOW_HEIGHT,
  count: number = GLOW_LAYER_COUNT,
): GlowLayer[] {
  const safeCount = Math.max(1, Math.floor(count));
  const outerWidth = Math.max(0, containerWidth) * GLOW_WIDTH_FACTOR;
  const layers: GlowLayer[] = [];
  for (let i = 0; i < safeCount; i += 1) {
    const t = safeCount === 1 ? 0 : i / (safeCount - 1);
    const width = outerWidth * (1 - 0.72 * t);
    const height = glowHeight * 2 * (1 - 0.8 * t);
    layers.push({
      width,
      height,
      // Ellipse centre sits on the top edge, so only its lower half paints and fades downward.
      top: -height / 2,
      left: (containerWidth - width) / 2,
      opacity: GLOW_LAYER_OPACITY,
      warm: t >= 0.45,
    });
  }
  return layers;
}

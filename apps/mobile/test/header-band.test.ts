import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  AURA_RINGS,
  AURA_SPECS,
  buildAuraRings,
  buildGlowSlices,
  GLOW_SLICES,
  GLOW_VIEWPORT_FRACTION,
  getGlowHeight,
  HEADER_BAND_FALLBACK_HEIGHT,
} from "../src/theme/header-band";
import { colors } from "../src/theme/tokens";

const alphaOf = (rgba: string): number => Number(/,\s*([\d.]+)\)$/.exec(rgba)?.[1]);

describe("getGlowHeight", () => {
  it("spans ~72% of the viewport height", () => {
    assert.equal(GLOW_VIEWPORT_FRACTION, 0.72);
    assert.equal(getGlowHeight(800), 576);
    assert.equal(getGlowHeight(1000), 720);
  });

  it("falls back for an unmeasured or invalid viewport", () => {
    assert.equal(getGlowHeight(0), HEADER_BAND_FALLBACK_HEIGHT);
    assert.equal(getGlowHeight(Number.NaN), HEADER_BAND_FALLBACK_HEIGHT);
  });
});

describe("buildGlowSlices", () => {
  const slices = buildGlowSlices();

  it("renders 24 slices hitting every anchor color exactly", () => {
    assert.equal(GLOW_SLICES, 24);
    assert.equal(slices.length, 24);
    assert.equal(slices[0], "rgba(255, 236, 173, 0.88)");
    assert.equal(slices[8], "rgba(255, 241, 196, 0.56)");
    assert.equal(slices[15], "rgba(255, 246, 218, 0.24)");
    assert.equal(slices[23], "rgba(250, 249, 246, 0)");
  });

  it("fades monotonically to fully transparent so there is no bottom edge", () => {
    const alphas = slices.map(alphaOf);
    for (let i = 1; i < alphas.length; i += 1) assert.ok((alphas[i] as number) <= (alphas[i - 1] as number));
    assert.equal(alphas[alphas.length - 1], 0);
  });

  it("never steps by more than a few percent between neighbouring slices (no banding)", () => {
    const alphas = slices.map(alphaOf);
    for (let i = 1; i < alphas.length; i += 1) assert.ok((alphas[i - 1] as number) - (alphas[i] as number) <= 0.06);
  });

  it("handles a single slice", () => {
    assert.deepEqual(buildGlowSlices(1), ["rgba(255, 236, 173, 0.88)"]);
  });
});

describe("buildAuraRings", () => {
  it("builds concentric rings per aura, shrinking from the outside in", () => {
    const rings = buildAuraRings(390);
    assert.equal(rings.length, AURA_SPECS.length * AURA_RINGS);
    const first = rings.slice(0, AURA_RINGS);
    for (let i = 1; i < first.length; i += 1) assert.ok((first[i] as { size: number }).size < (first[i - 1] as { size: number }).size);
  });

  it("composites each aura back to its nominal alpha at the center", () => {
    const rings = buildAuraRings(390);
    for (const [index, spec] of AURA_SPECS.entries()) {
      const stack = rings.slice(index * AURA_RINGS, (index + 1) * AURA_RINGS);
      const combined = 1 - stack.reduce((acc, ring) => acc * (1 - alphaOf(ring.backgroundColor)), 1);
      assert.ok(Math.abs(combined - spec.alpha) < 0.01);
    }
  });
});

describe("canvas, glow and accent tokens", () => {
  it("uses the warm-porcelain canvas, warm card hairline, tonal sheet and medallion crimson", () => {
    assert.equal(colors.porcelain, "#FAF9F6");
    assert.equal(colors.surface, "#FFFFFF");
    assert.equal(colors.borderCardWarm, "rgba(232, 226, 213, 0.85)");
    assert.equal(colors.sectionSheet, "#F3EFE6");
    assert.equal(colors.goldHero, "#E6B62C");
    assert.equal(colors.medallionCrimson, "#C83E32");
    assert.equal(colors.status.error.fg, "#C83E32");
  });
});

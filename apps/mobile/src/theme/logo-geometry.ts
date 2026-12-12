/**
 * `assets/images/logo.png` is 827 x 768 with transparent margins; the circular medallion occupies the bbox
 * (76, 28) - (742, 694), i.e. a 666 px disc centred at (409, 361). To show only the disc, the image is scaled so the
 * medallion is slightly larger than the clip circle and offset so its centre lands on the circle's centre. A circular
 * `overflow: hidden` clip then guarantees no transparent / square-corner pixels can ever peek through.
 */
export const LOGO_SOURCE = { width: 827, height: 768, discCenterX: 409, discCenterY: 361, discDiameter: 666 } as const;

/** Medallion over-scan inside the clip: hides the soft anti-aliased outer edge of the source disc. */
export const LOGO_OVERSCAN = 1.04;

export type LogoLayout = { width: number; height: number; left: number; top: number };

/** Size / position of the source image inside a circular clip of `diameter` px. */
export function getLogoImageLayout(diameter: number): LogoLayout {
  const scale = (diameter * LOGO_OVERSCAN) / LOGO_SOURCE.discDiameter;
  return {
    width: LOGO_SOURCE.width * scale,
    height: LOGO_SOURCE.height * scale,
    left: diameter / 2 - LOGO_SOURCE.discCenterX * scale,
    top: diameter / 2 - LOGO_SOURCE.discCenterY * scale,
  };
}

/** Ring thickness: 1.5px halo on Login, a crisp 1px ring in the Home header. */
export function getLogoRingWidth(halo: boolean): number {
  return halo ? 1.5 : 1;
}

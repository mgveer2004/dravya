/**
 * Dravya design tokens. Light-only, high-contrast palette chosen for outdoor readability in direct sunlight:
 * body text on surfaces stays at or above WCAG AAA (7:1) contrast, and interactive elements at or above AA (4.5:1).
 */
export const colors = {
  brand: "#0B5D4B",
  brandPressed: "#084536",
  brandTint: "#E3F2EE",
  onBrand: "#FFFFFF",

  background: "#F4F6F5",
  surface: "#FFFFFF",
  surfaceMuted: "#EEF1F0",
  border: "#B9C3C0",
  borderStrong: "#5E6B67",

  text: "#0E1A17",
  textMuted: "#3D4A46",
  textInverse: "#FFFFFF",
  placeholder: "#5E6B67",

  danger: "#A3161A",
  dangerTint: "#FCE8E8",
  warning: "#7A4B00",
  warningTint: "#FFF3D6",
  success: "#1B6B2A",
  successTint: "#E4F4E7",
  info: "#0B4F8A",
  infoTint: "#E3EEF9",

  disabled: "#9AA5A2",
  disabledText: "#F4F6F5",
  overlay: "rgba(14, 26, 23, 0.55)",
} as const;

export const spacing = {
  xxs: 4,
  xs: 8,
  sm: 12,
  md: 16,
  lg: 24,
  xl: 32,
  xxl: 48,
} as const;

export const radii = {
  sm: 6,
  md: 10,
  lg: 16,
  pill: 999,
} as const;

/** Minimum touch target for gloved / on-the-move use (above the 44pt iOS and 48dp Android guidelines). */
export const touchTarget = {
  min: 48,
  comfortable: 56,
} as const;

export const typography = {
  display: { fontSize: 34, lineHeight: 40, fontWeight: "800", letterSpacing: 0.5 },
  title: { fontSize: 24, lineHeight: 30, fontWeight: "700" },
  heading: { fontSize: 19, lineHeight: 25, fontWeight: "700" },
  body: { fontSize: 16, lineHeight: 23, fontWeight: "400" },
  bodyStrong: { fontSize: 16, lineHeight: 23, fontWeight: "600" },
  label: { fontSize: 15, lineHeight: 20, fontWeight: "600" },
  caption: { fontSize: 13, lineHeight: 18, fontWeight: "500" },
  button: { fontSize: 17, lineHeight: 22, fontWeight: "700" },
} as const;

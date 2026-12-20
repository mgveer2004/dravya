import type { TextStyle, ViewStyle } from "react-native";

/**
 * Dravya Health design tokens: the single source of truth for every color, spacing value, radius, type style and
 * shadow in `apps/mobile`. Mirrors `docs/design-system.md` (warm-cool executive palette). Screens import from here and
 * never hardcode hex values.
 */

/* -------------------------------------------------------------------------- */
/* Colors                                                                     */
/* -------------------------------------------------------------------------- */

export type StatusTone = { fg: string; bg: string; border: string };

const success: StatusTone = { fg: "#157A42", bg: "#ECFDF3", border: "#C6F0D8" };
const warning: StatusTone = { fg: "#9A6300", bg: "#FEF8E7", border: "#F6DF9F" };
const error: StatusTone = { fg: "#C83E32", bg: "#FEF2F1", border: "#F8CECA" };
const info: StatusTone = { fg: "#3655B3", bg: "#F0F4FF", border: "#D6E0FA" };

export const colors = {
  /* Canvas & surfaces */
  /** Crisp cool off-white canvas so pure-white cards separate with clear depth. */
  background: "#F8F9FB",
  surface: "#FFFFFF",
  surfaceTint: "#FBF7EA",
  surfaceMuted: "#F3F4F6",
  surfaceInput: "#F8F9FB",
  skeleton: "#EFECE4",
  scrim: "rgba(24, 26, 32, 0.48)",
  /** Privacy curtain over the blur while the app is backgrounded. */
  curtain: "rgba(248, 249, 251, 0.9)",
  /** MR Home warm-porcelain canvas the luminous top glow dissolves into. */
  porcelain: "#FAF9F6",
  /** Hairline for the white cards floating over the glow. */
  borderCardWarm: "rgba(232, 226, 213, 0.85)",
  /** Ring tone matching the glow's upper section (bell dot outline). */
  headerBand: "#FFF4CC",
  /** Dravya Medallion crimson: the "unexpected red" accent (motto bar, unread / live dots, attention dots). */
  medallionCrimson: "#C83E32",
  /** Warm-stone tonal sheet behind the MR Home Quick Actions, its card hairline, champagne icon badge and muted chevron. */
  sectionSheet: "#F3EFE6",
  borderWarm: "#E6E2D8",
  goldBadge: "#FBF6E6",
  /** Profile cards: warm 1px hairline. */
  hairlineWarm: "#ECE8DF",
  /** Directory cards: 1px vertical divider between the Doctor and Chemist zones. */
  hairlineCool: "#ECEEF2",
  /** Chemist corner badge: `N` (New) crimson on soft blush, `E` (Existing) emerald on soft mint. */
  chemistNewBg: error.bg,
  chemistExistingBg: "#ECFDF3",
  /** Amber dot / tag for an entity still PENDING_APPROVAL. */
  pendingAmber: "#D97706",
  chevronMuted: "#9CA3AF",
  /** Ambient champagne glow layers (stacked translucent surfaces, never a gradient library). */
  glowWarm: "#FFF5D6",
  glowSoft: "#FFF9E8",

  /* Brand gold */
  goldHighlight: "#EBC351",
  gold: "#D4A426",
  goldPressed: "#C2931B",
  /** Start Today's Route hero: one solid uniform warm gold (pressed state is `gold`). */
  goldHero: "#E6B62C",
  goldEdgeHighlight: "rgba(255, 255, 255, 0.65)",
  goldGlassPill: "rgba(255, 255, 255, 0.38)",
  /** Text and icons placed on satin gold. */
  goldInk: "#1C1914",
  /** Burnished gold for eyebrows, links, active icons on white. */
  goldText: "#9A7008",
  goldBorder: "#E8D08B",
  goldRing: "#E8C868",
  goldRingSoft: "#E5CFA0",
  goldFocus: "#C9971A",
  /** Charcoal scorecard (My Performance) and the reminder sheet's tinted inputs. */
  charcoal: "#1C1E21",
  charcoalRaised: "#23262B",
  onCharcoal: "#F7F4EC",
  onCharcoalMuted: "rgba(247, 244, 236, 0.72)",
  /** Top-edge wash on the scorecard. Kept at or under 0.14 so it never tints the type. */
  heroGlow: "rgba(230, 182, 44, 0.12)",
  trendUpBg: "rgba(46, 158, 98, 0.22)",
  trendUpFg: "#C8F5DC",
  trendDownBg: "rgba(214, 122, 58, 0.22)",
  trendDownFg: "#F8DCC4",
  trendFlatBg: "rgba(255, 255, 255, 0.08)",
  trendFlatFg: "rgba(247, 244, 236, 0.86)",
  heroTrack: "rgba(255, 255, 255, 0.14)",
  heroStrip: "rgba(255, 255, 255, 0.07)",
  heroStripLine: "rgba(255, 255, 255, 0.10)",
  /** ASM Home Month to Date strip: deep warm espresso card, ivory numbers, sand labels, champagne-gold accents. */
  espresso: "#1F1D1A",
  onEspresso: "#FAF7F0",
  onEspressoMuted: "#B8B0A2",
  espressoGold: "#E5C158",
  espressoBorder: "rgba(212, 175, 55, 0.24)",
  espressoDivider: "rgba(212, 175, 55, 0.16)",
  inputFill: "#F7F7F5",
  tabActivePill: "#FBF3D5",
  /** Warm-gold shadow tint. */
  shadowGold: "#8A6B1E",
  /* Live route map: the armed arrival circle of the active stop (translucent gold over the tiles). */
  geofenceFill: "rgba(212, 164, 38, 0.14)",
  geofenceStroke: "rgba(154, 112, 8, 0.7)",
  /* Neutral action anchor (Sign In, I Agree, Continue) */
  action: "#23262F",
  onAction: "#FFFFFF",

  /* Dravya Field Palette (Live Route): sunlight-legible field actions, champagne controls, crimson End Route, map pins */
  field: {
    primary: "#145348",
    primaryPressed: "#0F3F37",
    onPrimary: "#FFFDF9",
    primaryTint: "#E8F2EF",
    primaryTintBorder: "#B8D4CB",
    disabled: "#E5E0D5",
    onDisabled: "#8C8476",
    control: "#FBF6EB",
    controlBorder: "#E7D8B6",
    bronze: "#5C4620",
    danger: "#C62828",
    dangerTint: "#FEF2F2",
    dangerBorder: "#FCA5A5",
    onDanger: "#FFFFFF",
    pinPlanned: "#5E6573",
    pinSkipped: "#B7791F",
    pinSkippedTint: "#FDF3E1",
    pinDone: "#157A42",
    mapPill: "rgba(255, 255, 255, 0.96)",
  },

  /* Text */
  text: "#1C1E26",
  textSecondary: "#5E6573",
  textMuted: "#8D95A5",
  textInverse: "#FFFFFF",

  /* Borders */
  border: "#E8EBF0",
  borderInput: "#DCE0E7",
  borderElevated: "#E6E9EF",
  borderModal: "#EAECEF",
  borderDisabled: "#E2E5EB",
  borderTabBar: "#ECEEF2",

  /* Semantic status pills */
  status: { success, warning, error, info },

  /* Legacy aliases kept so the not-yet-redesigned ASM flow compiles with readable colors. Prefer the names above. */
  brand: "#9A7008",
  brandPressed: "#C2931B",
  brandTint: "#FBF7EA",
  onBrand: "#FFFFFF",
  borderStrong: "#5E6573",
  placeholder: "#8D95A5",
  danger: error.fg,
  dangerTint: error.bg,
  warning: warning.fg,
  warningTint: warning.bg,
  success: success.fg,
  successTint: success.bg,
  info: info.fg,
  infoTint: info.bg,
  disabled: "#8D95A5",
  disabledText: "#FFFFFF",
  overlay: "rgba(24, 26, 32, 0.48)",
} as const;

/* -------------------------------------------------------------------------- */
/* Spacing, radii, touch targets                                              */
/* -------------------------------------------------------------------------- */

/** Strict 4px grid: 4, 8, 12, 16, 20, 24, 32, 40, 48. */
export const spacing = {
  xxs: 4,
  xs: 8,
  sm: 12,
  md: 16,
  /** Standard screen gutter (>= 375dp). */
  screen: 20,
  lg: 24,
  xl: 32,
  xxxl: 40,
  xxl: 48,
} as const;

/** Screen gutter: 20 on standard phones, 16 on compact (< 375dp) devices. */
export const COMPACT_WIDTH_DP = 375;
export function getScreenPadding(windowWidth: number): number {
  return windowWidth < COMPACT_WIDTH_DP ? spacing.md : spacing.screen;
}

/** 10 inputs / small badges, 14 buttons, 18 content cards, 22 hero + login + modals, 9999 pills and medallions. */
export const radii = {
  sm: 10,
  md: 14,
  /** List rows (Today's Stops). */
  row: 16,
  lg: 18,
  xl: 22,
  pill: 9999,
} as const;

/** Minimum hit area for every tappable element (design system: 44 x 44). */
export const touchTarget = {
  min: 44,
  comfortable: 50,
} as const;

/** Fixed component metrics from the design system. */
export const sizes = {
  button: 50,
  buttonSecondary: 48,
  input: 50,
  pill: 28,
  heroMinHeight: 82,
  tabBarBase: 62,
  tabPillWidth: 48,
  tabPillHeight: 36,
  iconCircle: 38,
} as const;

/* -------------------------------------------------------------------------- */
/* Typography                                                                 */
/* -------------------------------------------------------------------------- */

/** Numbers that must not jitter: KPI counts, stop badges, timers, timestamps. */
export const tabularNums: Pick<TextStyle, "fontVariant"> = { fontVariant: ["tabular-nums"] };

/**
 * Plus Jakarta Sans is the target family; until the font package ships in the dev client the platform sans-serif is
 * used (no `fontFamily` set), which is the design system's documented fallback.
 */
export const typography = {
  /** Display / greeting */
  display: { fontSize: 24, lineHeight: 30, fontWeight: "700", letterSpacing: -0.4 },
  /** Screen title */
  title: { fontSize: 20, lineHeight: 26, fontWeight: "700", letterSpacing: -0.3 },
  /** Section heading */
  heading: { fontSize: 16, lineHeight: 22, fontWeight: "600", letterSpacing: -0.15 },
  /** Card title / button */
  cardTitle: { fontSize: 15, lineHeight: 20, fontWeight: "600" },
  button: { fontSize: 15, lineHeight: 20, fontWeight: "600" },
  body: { fontSize: 14, lineHeight: 20, fontWeight: "400" },
  bodyStrong: { fontSize: 14, lineHeight: 20, fontWeight: "600" },
  /** Label / chip */
  label: { fontSize: 12, lineHeight: 16, fontWeight: "600" },
  caption: { fontSize: 12, lineHeight: 16, fontWeight: "500" },
  /** Eyebrow / micro (render uppercase) */
  eyebrow: { fontSize: 11, lineHeight: 14, fontWeight: "700", letterSpacing: 0.8, textTransform: "uppercase" },
  micro: { fontSize: 11, lineHeight: 14, fontWeight: "600" },
  /** KPI metric value (pair with `tabularNums`) */
  kpi: { fontSize: 22, lineHeight: 26, fontWeight: "700", fontVariant: ["tabular-nums"] },
} as const satisfies Record<string, TextStyle>;

/** Largest system-font scale allowed on headers, pills, KPIs and buttons so large Android font settings never shatter layout. */
export const fontScale = { header: 1.25, kpi: 1.2 } as const;

/* -------------------------------------------------------------------------- */
/* Shadows (iOS shadow* + Android elevation, no harsh black)                  */
/* -------------------------------------------------------------------------- */

export const shadows = {
  /** KPI, quick-action and list cards. */
  card: {
    shadowColor: colors.text,
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.04,
    shadowRadius: 8,
    elevation: 1,
  },
  /** Login card, hero route card, bottom navigation. */
  elevated: {
    shadowColor: colors.shadowGold,
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.1,
    shadowRadius: 16,
    elevation: 3,
  },
  /** Popup modals. */
  modal: {
    shadowColor: colors.text,
    shadowOffset: { width: 0, height: 12 },
    shadowOpacity: 0.14,
    shadowRadius: 24,
    elevation: 6,
  },
  /** Controls, pills and cards floating over satellite map tiles. */
  floating: {
    shadowColor: colors.text,
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.16,
    shadowRadius: 10,
    elevation: 4,
  },
  /** Faint warm glow behind the gold logo halo. */
  halo: {
    shadowColor: colors.shadowGold,
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.18,
    shadowRadius: 8,
    elevation: 2,
  },
} as const satisfies Record<string, ViewStyle>;

/** Motion durations (ms): press feedback, modal fade/scale, tab pill transition. */
export const motion = { press: 100, modal: 220, tab: 250 } as const;

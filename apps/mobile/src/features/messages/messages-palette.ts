import { colors } from "../../theme/tokens";

/** Warm-ivory palette shared by the Messages tab and the 1-on-1 chat: grounded surfaces, warm hairlines, gold Send. */
export const messagesPalette = {
  canvas: "#FAF7F0",
  headerSurface: "#FFFDF9",
  headerHairline: "#ECE5D5",
  composerSurface: "#F7F3E8",
  composerHairline: "#E8E0CE",
  inputSurface: colors.surface,
  inputBorder: "#E2D9C5",
  bubbleTheirsBorder: "#EAE3D2",
  sendActive: colors.goldHero,
  sendPressed: colors.gold,
  onSendActive: colors.goldInk,
  sendDisabled: colors.field.disabled,
  onSendDisabled: colors.field.onDisabled,
} as const;

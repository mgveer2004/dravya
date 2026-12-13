import type MaterialCommunityIcons from "@expo/vector-icons/MaterialCommunityIcons";
import type { PinKind } from "../types";

export const PIN_ICON: Readonly<Record<PinKind, keyof typeof MaterialCommunityIcons.glyphMap>> = {
  FRONT_DOOR: "stethoscope",
  MAIN_GATE: "hospital-building",
  CHEMIST: "storefront",
};

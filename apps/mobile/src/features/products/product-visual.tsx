import Ionicons from "@expo/vector-icons/Ionicons";
import { useState } from "react";
import { Image, StyleSheet, View } from "react-native";
import { colors, radii } from "../../theme/tokens";
import { dosageKind, type CatalogView, type DosageKind } from "./catalog";

const ICONS: Record<DosageKind, keyof typeof Ionicons.glyphMap> = {
  respules: "cloud-outline",
  tablets: "medical-outline",
  syrup: "flask-outline",
  drops: "water-outline",
  vials: "beaker-outline",
  suspension: "layers-outline",
  other: "medkit-outline",
};

function therapyColors(area: string | null): { fg: string; bg: string } {
  switch (area) {
    case "Respiratory":
      return { fg: colors.info, bg: colors.status.info.bg };
    case "Pediatrics":
      return { fg: colors.goldText, bg: colors.goldBadge };
    case "Gynaecology":
      return { fg: colors.pendingAmber, bg: colors.warningTint };
    case "Gastro":
      return { fg: colors.success, bg: colors.successTint };
    default:
      return { fg: colors.goldText, bg: colors.surfaceTint };
  }
}

/** 48px list thumbnail or 64px hero thumbnail. A missing photo is a dosage-form badge, never an empty frame. */
export function PackVisual({ product, size }: { product: CatalogView; size: 48 | 64 }) {
  const [failed, setFailed] = useState(false);
  const uri = product.imageUrl;
  const tint = therapyColors(product.therapyArea);
  const framed = Boolean(uri) && !failed;
  const radius = size === 64 ? radii.sm : 14;

  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[
        styles.box,
        {
          width: size,
          height: size,
          borderRadius: radius,
          backgroundColor: framed ? colors.surface : tint.bg,
          borderColor: framed ? colors.goldBorder : tint.bg,
        },
      ]}
    >
      {framed && uri ? (
        <Image
          source={{ uri }}
          style={{ width: size - 8, height: size - 8 }}
          resizeMode="contain"
          onError={() => setFailed(true)}
        />
      ) : (
        <Ionicons name={ICONS[dosageKind(product.dosageForm)]} size={size === 64 ? 28 : 22} color={tint.fg} />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  box: { alignItems: "center", justifyContent: "center", borderWidth: 1, overflow: "hidden" },
});

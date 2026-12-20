import { ComingSoon } from "../../components/coming-soon";

export default function AsmProducts() {
  return (
    <ComingSoon
      title="Product Catalog"
      step="5.5"
      icon="medkit-outline"
      description="The read-only Dravya brand catalog your MRs use in the field: compositions, therapy areas and highlights."
      showBack
      backFallback="/(asm)/(tabs)"
    />
  );
}

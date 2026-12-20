import { ComingSoon } from "../../components/coming-soon";

export default function AsmTerritories() {
  return (
    <ComingSoon
      title="Territory & Handovers"
      step="5.6"
      icon="git-compare-outline"
      description="Your zones and Areas, which MR covers each one, and Area handovers between MRs."
      showBack
      backFallback="/(asm)/(tabs)"
    />
  );
}

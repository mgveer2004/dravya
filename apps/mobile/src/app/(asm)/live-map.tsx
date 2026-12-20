import { ComingSoon } from "../../components/coming-soon";

export default function AsmLiveMap() {
  return (
    <ComingSoon
      title="Live MR Tracking Map"
      step="5.2"
      icon="navigate-outline"
      description="See where each MR on your team is right now and how far along today's route they are."
      showBack
      backFallback="/(asm)/(tabs)"
    />
  );
}

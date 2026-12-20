import { ComingSoon } from "../../components/coming-soon";

export default function AsmActivityLog() {
  return (
    <ComingSoon
      title="Activity Log"
      step="5.6"
      icon="time-outline"
      description="Your team's visit history by Area, doctor and chemist, with each visit's summary."
      showBack
      backFallback="/(asm)/(tabs)"
    />
  );
}

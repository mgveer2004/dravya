import { ComingSoon } from "../../components/coming-soon";

export default function AsmDirectory() {
  return (
    <ComingSoon
      title="Team Directory"
      step="5.5"
      icon="library-outline"
      description="Every doctor and chemist across your Areas, with profiles, visit history and links."
      showBack
      backFallback="/(asm)/(tabs)"
    />
  );
}

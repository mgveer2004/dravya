import { useLocalSearchParams } from "expo-router";
import { AsmMrProfileView } from "../../../../features/asm/asm-mr-profile-view";

function oneParam(value: string | string[] | undefined): string {
  if (Array.isArray(value)) return value[0] ?? "";
  return value ?? "";
}

export default function AsmMrProfileRoute() {
  const params = useLocalSearchParams<{ mrId?: string | string[] }>();
  return <AsmMrProfileView mrId={oneParam(params.mrId)} />;
}

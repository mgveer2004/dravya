import { useLocalSearchParams } from "expo-router";
import { AsmMrEodView } from "../../../../features/asm/asm-mr-eod-view";

function oneParam(value: string | string[] | undefined): string {
  if (Array.isArray(value)) return value[0] ?? "";
  return value ?? "";
}

/** `/(asm)/mr/:mrId/eod?date=YYYY-MM-DD`: one MR's Daily EOD Report (the date defaults to IST today). */
export default function AsmMrEodRoute() {
  const params = useLocalSearchParams<{ mrId?: string | string[]; date?: string | string[] }>();
  return <AsmMrEodView mrId={oneParam(params.mrId)} dateParam={oneParam(params.date)} />;
}

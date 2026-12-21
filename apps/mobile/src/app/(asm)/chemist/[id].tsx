import { useLocalSearchParams } from "expo-router";
import { AsmChemistProfileView } from "../../../features/asm/asm-chemist-profile-view";

export default function AsmChemistProfile() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return <AsmChemistProfileView id={id ?? ""} />;
}

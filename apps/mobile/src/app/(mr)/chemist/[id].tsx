import { useLocalSearchParams } from "expo-router";
import { ChemistProfileScreen } from "../../../features/directory/components/chemist-profile-screen";

export default function ChemistProfile() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return <ChemistProfileScreen id={id} />;
}

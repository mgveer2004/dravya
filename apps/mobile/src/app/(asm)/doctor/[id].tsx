import { useLocalSearchParams } from "expo-router";
import { AsmDoctorProfileView } from "../../../features/asm/asm-doctor-profile-view";

export default function AsmDoctorProfile() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return <AsmDoctorProfileView id={id ?? ""} />;
}

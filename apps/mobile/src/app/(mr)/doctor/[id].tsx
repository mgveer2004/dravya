import { useLocalSearchParams } from "expo-router";
import { DoctorProfileScreen } from "../../../features/directory/components/doctor-profile-screen";

export default function DoctorProfile() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return <DoctorProfileScreen id={id} />;
}

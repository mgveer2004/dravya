import { Stack } from "expo-router";
import { RoleHome } from "../../components/role-home";

export default function MrHome() {
  return (
    <>
      <Stack.Screen options={{ title: "MR Home" }} />
      <RoleHome role="MR" />
    </>
  );
}

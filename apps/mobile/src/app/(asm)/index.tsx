import { Stack } from "expo-router";
import { RoleHome } from "../../components/role-home";

export default function AsmHome() {
  return (
    <>
      <Stack.Screen options={{ title: "ASM Home" }} />
      <RoleHome role="ASM" />
    </>
  );
}

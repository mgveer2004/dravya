import type { Role } from "@dravya/shared";

export type MobileRole = Extract<Role, "MR" | "ASM">;

// Placeholder until the expo-secure-store backed auth session is implemented.
export function useMobileRole(): MobileRole {
  return "MR";
}

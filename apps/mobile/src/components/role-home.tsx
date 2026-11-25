import { PAGINATION_DEFAULT_LIMIT, VISIT_STATUSES } from "@dravya/shared";
import { StyleSheet, Text, View } from "react-native";
import type { MobileRole } from "../session/mobile-role";

export function RoleHome({ role }: { role: MobileRole }) {
  return (
    <View style={styles.container}>
      <Text style={styles.title}>Dravya · {role}</Text>
      <Text style={styles.body}>
        @dravya/shared resolved: {VISIT_STATUSES.length} visit statuses, default page size{" "}
        {PAGINATION_DEFAULT_LIMIT}.
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    padding: 24,
  },
  title: {
    fontSize: 22,
    fontWeight: "600",
  },
  body: {
    fontSize: 14,
    textAlign: "center",
    opacity: 0.7,
  },
});

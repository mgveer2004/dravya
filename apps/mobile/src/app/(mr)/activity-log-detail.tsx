import { useLocalSearchParams } from "expo-router";
import { useMemo } from "react";
import { ActivityLogDetailScreen } from "../../features/activity-logs/activity-log-detail-screen";
import { parseDetailParams } from "../../features/activity-logs/detail-route";

export default function MrActivityLogDetail() {
  const { entityType, entityId, name, microAreaName } = useLocalSearchParams<{ entityType: string; entityId: string; name?: string; microAreaName?: string }>();
  const target = useMemo(() => parseDetailParams({ entityType, entityId, name, microAreaName }), [entityType, entityId, name, microAreaName]);
  return <ActivityLogDetailScreen target={target} />;
}

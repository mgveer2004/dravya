import { useFocusEffect } from "expo-router";
import { useCallback, useState } from "react";
import { useUserId } from "../../home/use-home-data";
import { database } from "../../services/runtime";
import { listPlannerEventsByDate } from "../../storage/planner-events";
import { getCurrentIstDateString } from "../../utils/ist-date";

/** Title of the first personal reminder on today's IST date, for the home tile. */
export function useTodayReminderTitle(): string | null {
  const userId = useUserId();
  const [title, setTitle] = useState<string | null>(null);

  useFocusEffect(
    useCallback(() => {
      if (!userId) return;
      let cancelled = false;
      void database
        .get()
        .then((db) => listPlannerEventsByDate(db, getCurrentIstDateString()))
        .then((events) => {
          if (!cancelled) setTitle(events[0]?.title ?? null);
        })
        .catch(() => {
          if (!cancelled) setTitle(null);
        });
      return () => {
        cancelled = true;
      };
    }, [userId]),
  );

  return userId ? title : null;
}

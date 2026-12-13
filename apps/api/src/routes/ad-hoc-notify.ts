import type { Role } from "@dravya/shared";
import type { Sessions } from "../db/session.ts";
import { logger } from "../logger.ts";

/**
 * Tells the direct ASM an ad-hoc stop awaits a decision (REST ad-hoc stop and the AD_HOC_STOP_ADDED sync item).
 * `public.notifications` is written only by the admin role, so this is a second, actor-verified admin transaction
 * run after the stop committed; a failure is logged and never fails the stop. At most one notification per stop.
 */
export async function notifyAdHocStop(
  sessions: Sessions,
  actor: { userId: string; role: Role },
  routeId: string,
  stopId: string,
): Promise<void> {
  try {
    await sessions.withActorAdminSession(actor, async (client) => {
      await client.query(
        `INSERT INTO public.notifications (user_id, type, title, body, metadata)
         SELECT mr.manager_id, 'AD_HOC_STOP_PENDING', 'Ad-hoc stop awaiting your decision',
                mr.full_name || ' added an ad-hoc stop. Approve or reject it before 9:30 PM IST.',
                jsonb_build_object('route_plan_id', $2::uuid, 'route_plan_stop_id', $3::uuid, 'mr_user_id', mr.id)
         FROM public.users AS mr
         WHERE mr.id = $1 AND mr.manager_id IS NOT NULL
           AND NOT EXISTS (
             SELECT 1 FROM public.notifications AS n
             WHERE n.user_id = mr.manager_id AND n.type = 'AD_HOC_STOP_PENDING' AND n.metadata ->> 'route_plan_stop_id' = $3::text
           )`,
        [actor.userId, routeId, stopId],
      );
    });
  } catch (err) {
    logger.warn({ err, stopId }, "ad-hoc stop notification failed");
  }
}

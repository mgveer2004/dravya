import type { LiveMapPin } from "@dravya/shared";
import type { Sessions } from "../db/session.ts";
import { logger } from "../logger.ts";
import { createLiveStore, istDayStartMs, type LiveStore } from "./live-store.ts";
import { loadLiveSnapshots, loadThresholds, type ScopedMr } from "./queries.ts";
import type { LiveEvent, LivePublication, LivePublisher } from "./types.ts";

const PRUNE_INTERVAL_MS = 60_000;

export type LiveHub = LivePublisher & {
  readonly store: LiveStore;
  now(): number;
  /** `GET /ready` stays 503 until the boot hydration finished. */
  isHydrated(): boolean;
  /**
   * One-time cold-start load of `location_pings WHERE is_latest = true` (today's active / ended routes) into the
   * in-memory store. Runs as an ACTIVE CEO session, so the same forced RLS and zero extra grants apply; with no CEO
   * yet there is nothing to show and the store simply starts empty.
   */
  hydrate(): Promise<void>;
  /** Today's pins of the given (already RLS-scoped) MRs, with live status tags. Shared by REST and the WS snapshot. */
  pinsFor(mrs: readonly ScopedMr[]): LiveMapPin[];
  subscribe(listener: (event: LiveEvent) => void): () => void;
  close(): void;
};

export type LiveHubDeps = { sessions: Sessions; now?: () => number };

export function createLiveHub(deps: LiveHubDeps): LiveHub {
  const now = deps.now ?? Date.now;
  const store = createLiveStore();
  const listeners = new Set<(event: LiveEvent) => void>();
  let hydrated = false;

  const prune = setInterval(() => store.prune(now()), PRUNE_INTERVAL_MS);
  prune.unref();

  const emit = (event: LiveEvent) => {
    for (const listener of listeners) {
      try {
        listener(event);
      } catch (err) {
        logger.error({ err }, "live event listener failed");
      }
    }
  };

  return {
    store,
    now,
    isHydrated: () => hydrated,

    async hydrate() {
      const ceoId = await deps.sessions.withAdminSession(async (client) => {
        const { rows } = await client.query<{ id: string }>(
          "SELECT id FROM public.users WHERE role = 'CEO' AND status = 'ACTIVE' ORDER BY created_at, id LIMIT 1",
        );
        return rows[0]?.id ?? null;
      });

      if (ceoId) {
        const { thresholds, snapshots } = await deps.sessions.withSession(ceoId, "CEO", async (client) => ({
          thresholds: await loadThresholds(client),
          snapshots: await loadLiveSnapshots(client, null),
        }));
        store.setThresholds(thresholds);
        for (const snapshot of snapshots) store.apply(snapshot, snapshot.recordedAtMs);
        logger.info({ positions: store.size }, "live position store hydrated");
      } else {
        logger.warn("no ACTIVE CEO found; live position store starts empty");
      }
      hydrated = true;
    },

    pinsFor(mrs) {
      const nowMs = now();
      const todayStart = istDayStartMs(nowMs);
      const pins: LiveMapPin[] = [];
      for (const mr of mrs) {
        const state = store.get(mr.id);
        if (!state || state.occurredAtMs < todayStart) continue;
        pins.push(store.toPin(state, nowMs, { mrName: mr.full_name, asmUserId: mr.manager_id }));
      }
      return pins;
    },

    /** Post-commit only. Never throws: a broken fan-out must not fail an already committed request. */
    publish(publication: LivePublication) {
      try {
        const at = now();
        if (publication.position) {
          const state = store.apply(publication.position, at);
          emit({ kind: "position", mrUserId: state.mrUserId, pin: store.toPin(state, at) });
        }
        for (const alert of publication.alerts) {
          if (alert.alert_type === "DLP_INCIDENT") continue; // Senior Manager / CEO only, and never pushed live.
          emit({ kind: "alert", mrUserId: alert.subject_user_id, alert });
        }
        for (const card of publication.cards) {
          emit({ kind: "bell_card", mrUserId: card.mr_user_id, card });
        }
      } catch (err) {
        logger.error({ err }, "live publication failed");
      }
    },

    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },

    close() {
      clearInterval(prune);
      listeners.clear();
    },
  };
}

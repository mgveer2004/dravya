import { useCallback, useEffect, useRef } from "react";
import { database } from "../../services/runtime";
import { saveVisitDraft } from "../../storage/visit-drafts";

const SAVE_DELAY_MS = 250;

/**
 * Replaces `draft_json` after edits. The first snapshot is the row just loaded, so opening the sheet does not
 * rewrite it. Closing the sheet flushes the latest edit. `form_opened_at` is never moved.
 */
export function useVisitDraftPersistence(routePlanId: string, entityId: string, ready: boolean, json: string | null): void {
  const saved = useRef<string | null>(null);
  const identity = useRef(`${routePlanId}:${entityId}`);
  const snapshot = useRef({ json, ready, routePlanId, entityId });

  const persist = useCallback((draftJson: string, planId: string, targetId: string) => {
    void database
      .get()
      .then((db) => saveVisitDraft(db, { routePlanId: planId, entityId: targetId, draftJson, nowIso: new Date().toISOString() }))
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    snapshot.current = { json, ready, routePlanId, entityId };
  }, [json, ready, routePlanId, entityId]);

  useEffect(() => {
    const key = `${routePlanId}:${entityId}`;
    if (identity.current !== key) {
      identity.current = key;
      saved.current = null;
    }
    if (!ready || json === null) return;
    if (saved.current === null) {
      saved.current = json;
      return;
    }
    if (saved.current === json) return;
    const handle = setTimeout(() => {
      saved.current = json;
      persist(json, routePlanId, entityId);
    }, SAVE_DELAY_MS);
    return () => clearTimeout(handle);
  }, [ready, json, routePlanId, entityId, persist]);

  useEffect(() => {
    return () => {
      const pending = snapshot.current;
      if (!pending.ready || pending.json === null || saved.current === pending.json) return;
      saved.current = pending.json;
      persist(pending.json, pending.routePlanId, pending.entityId);
    };
  }, [routePlanId, entityId, persist]);
}

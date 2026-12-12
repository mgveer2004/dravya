import * as Crypto from "expo-crypto";
import { useCallback, useRef, useState } from "react";
import type { SubmitOutcome, SubmitTarget } from "../submit-entity";
import { useSubmitEntity } from "../use-directory-data";

/**
 * Submit for Approval plumbing shared by Add Doctor and Add Chemist:
 *  - one client_uuid per form instance, reused on every retry, so a double submit or an offline replay can never create
 *    the entity twice (the API and the 0014 unique index dedupe on it);
 *  - a synchronous in-flight lock, so a second tap before React re-renders is ignored.
 */
export function useAddEntitySubmit() {
  const mutation = useSubmitEntity();
  const [clientUuid] = useState<string>(() => Crypto.randomUUID());
  const inFlight = useRef(false);
  const [busy, setBusy] = useState(false);

  const submit = useCallback(
    async (target: SubmitTarget): Promise<SubmitOutcome> => {
      inFlight.current = true;
      setBusy(true);
      try {
        return await mutation.mutateAsync(target);
      } finally {
        inFlight.current = false;
        setBusy(false);
      }
    },
    [mutation],
  );

  /** True while a submit is running: callers return early before validating again. */
  const isLocked = useCallback(() => inFlight.current, []);

  return { clientUuid, busy, isLocked, submit };
}

import type { ChemistLinkTier } from "@dravya/shared";
import { useCallback, useState } from "react";
import { useToast } from "../../../components/toast";
import { describeLinkError } from "../link-requests";
import { LINK_TIER_LABEL } from "../models";
import { useCreateLinkRequest } from "../use-directory-data";

/** Open/close + submit state of the `+ Link` picker; on success it closes and confirms with a toast. */
export function useLinkFlow(partnerNoun: "chemist" | "doctor") {
  const toast = useToast();
  const mutation = useCreateLinkRequest();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const show = useCallback(() => {
    setError(null);
    setOpen(true);
  }, []);
  const close = useCallback(() => setOpen(false), []);

  /** Resolves once the request settles, so a single-press gate stays locked for the whole round trip. */
  const submit = useCallback(
    async (doctorId: string, chemistId: string, tier: ChemistLinkTier): Promise<void> => {
      if (mutation.isPending) return;
      setError(null);
      try {
        await mutation.mutateAsync({ doctorId, chemistId, tier });
        setOpen(false);
        toast.show(`${LINK_TIER_LABEL[tier]} link request sent. Your ASM will review this ${partnerNoun} link.`, "info");
      } catch (err) {
        setError(describeLinkError(err));
      }
    },
    [mutation, partnerNoun, toast],
  );

  return { open, error, submitting: mutation.isPending, show, close, submit };
}

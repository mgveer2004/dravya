import { useState } from "react";
import { ConfirmModal } from "../components/confirm-modal";
import { useSession } from "./session-context";
import { signOutConfirmCopy } from "./sign-out-copy";

/** The one sign-out confirmation shared by every profile surface: warns about unsynced records, then logs out. */
export function useSignOut() {
  const { state, actions } = useSession();
  const [open, setOpen] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const copy = signOutConfirmCopy(state.pendingOutboxCount, state.pendingGpsCount);

  const signOut = async () => {
    setSigningOut(true);
    try {
      await actions.logout();
    } finally {
      setSigningOut(false);
    }
  };

  const signOutDialog = (
    <ConfirmModal
      visible={open}
      title={copy.title}
      message={copy.message}
      confirmLabel={copy.confirmLabel}
      icon="log-out-outline"
      tone="destructive"
      busy={signingOut}
      onCancel={() => {
        if (!signingOut) setOpen(false);
      }}
      onConfirm={() => void signOut()}
    />
  );

  return { confirmSignOut: () => setOpen(true), signingOut, signOutDialog };
}

/** Exact sign-out warning. Unsynced records are named; a clean phone gets the shorter line. */
export function signOutConfirmCopy(pendingOutboxCount: number): { title: string; message: string; confirmLabel: string } {
  return {
    title: "Sign out of Dravya?",
    confirmLabel: "Sign Out",
    message:
      pendingOutboxCount > 0
        ? `${pendingOutboxCount} record${pendingOutboxCount === 1 ? " has" : "s have"} not synced yet. Dravya will try to send them first; anything still unsent will be permanently deleted from this phone.`
        : "All Dravya data on this phone will be removed.",
  };
}

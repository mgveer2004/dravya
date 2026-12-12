import { useState } from "react";
import { Alert } from "react-native";
import { useSession } from "./session-context";

/** The one sign-out confirmation shared by every profile surface: warns about unsynced records, then logs out. */
export function useSignOut() {
  const { state, actions } = useSession();
  const [signingOut, setSigningOut] = useState(false);

  const signOut = async () => {
    setSigningOut(true);
    try {
      await actions.logout();
    } finally {
      setSigningOut(false);
    }
  };

  const confirmSignOut = () => {
    const pending = state.pendingOutboxCount;
    Alert.alert(
      "Sign out of Dravya?",
      pending > 0
        ? `${pending} record${pending === 1 ? " has" : "s have"} not synced yet. Dravya will try to send them first; anything still unsent will be permanently deleted from this phone.`
        : "All Dravya data on this phone will be removed.",
      [
        { text: "Cancel", style: "cancel" },
        { text: "Sign Out", style: "destructive", onPress: () => void signOut() },
      ],
    );
  };

  return { confirmSignOut, signingOut };
}

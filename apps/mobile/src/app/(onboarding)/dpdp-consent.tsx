import { TermsConsentModal } from "../../features/onboarding/terms-consent-modal";
import { useSession } from "../../session/session-context";

/** Terms & Location Consent gate. Acceptance is persisted by the existing session action; Decline signs the user out. */
export default function DpdpConsentScreen() {
  const { actions } = useSession();
  return <TermsConsentModal onAccept={() => actions.acceptDpdpNotice()} onDecline={() => void actions.logout()} />;
}

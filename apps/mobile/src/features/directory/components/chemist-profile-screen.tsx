import { useCallback } from "react";
import { StyleSheet, Text } from "react-native";
import { useSinglePress } from "../../../hooks/use-single-press";
import { colors, typography } from "../../../theme/tokens";
import { canRequestLinkFromChemist, eligibleDoctorsForChemist } from "../link-requests";
import { doctorsLinkedTo } from "../profile";
import { canEditProfile, OFFLINE_ROW_NOTE } from "../profile-edit";
import { chemistDetails, chemistHero, contactActions, contactRows, linkDistanceLabel, linkedRowSubtitle, linkSubtitle, orderLinked, statusPill, visitStats } from "../profile-view";
import { useDirectoryData } from "../use-directory-data";
import { useOpenProfile } from "../use-open-profile";
import { LinkPickerModal } from "./link-picker-modal";
import { ProfileCard, ProfileMessage, ProfileScaffold } from "./profile-chrome";
import { ContactCard } from "./profile-contact";
import { ProfileFieldEditModal } from "./profile-field-edit-modal";
import { DetailsGridCard, LinkButton, LinkedRow, LinkPendingPill, MetricsStrip, ProfileHeroCard } from "./profile-sections";
import { StockHistorySection } from "./stock-history-section";
import { useLinkFlow } from "./use-link-flow";
import { useProfileEdit } from "./use-profile-edit";

/** Full-page Chemist profile: hero, contact card, visit metrics, store details, linked doctors, `+ Link` and stock history. */
export function ChemistProfileScreen({ id }: { id: string }) {
  const { doctors, chemists, isLoading } = useDirectoryData();
  const open = useOpenProfile();
  const link = useLinkFlow("doctor");
  const showLink = useSinglePress(link.show);

  const chemist = chemists.find((candidate) => candidate.id === id) ?? null;
  const edit = useProfileEdit(chemist);

  const candidatesFor = useCallback((query: string) => (chemist === null ? [] : eligibleDoctorsForChemist(chemist, doctors, query)), [chemist, doctors]);

  if (chemist === null) {
    return <ProfileMessage eyebrow="Chemist Profile" loading={isLoading} message="This chemist is not in your directory any more." />;
  }

  const linked = orderLinked(doctorsLinkedTo(chemist, doctors));
  const canLink = canRequestLinkFromChemist(chemist);
  const canEdit = canEditProfile(chemist);
  const editNote = chemist.localSync ? OFFLINE_ROW_NOTE : null;

  return (
    <ProfileScaffold eyebrow="Chemist Profile" status={statusPill(chemist.status, chemist.localSync)}>
      <ProfileHeroCard kind="chemist" hero={chemistHero(chemist, linked.length === 0)} />
      <ContactCard actions={contactActions(chemist)} rows={contactRows(chemist, canEdit)} onAction={edit.open} note={editNote} />
      <MetricsStrip tiles={visitStats(chemist)} />
      <DetailsGridCard title="Store Details" details={chemistDetails(chemist, canEdit)} onAction={edit.open} note={editNote} />

      <ProfileCard
        title="Linked Doctors"
        right={canLink ? <LinkButton prominent={linked.length === 0 && chemist.pendingLinks.length === 0} onPress={showLink} label="Link a doctor for ASM approval" /> : null}
      >
        {linked.length === 0 && chemist.pendingLinks.length === 0 ? <Text style={styles.muted}>Not linked to a doctor yet (independent chemist).</Text> : null}
        {linked.map(({ link: tiered, partner }) =>
          partner ? (
            <LinkedRow
              key={tiered.linkId}
              kind="doctor"
              title={partner.name}
              subtitle={linkedRowSubtitle(tiered, [partner.specialty, partner.microAreaName])}
              tier={tiered.tier}
              distance={linkDistanceLabel(tiered.distanceMeters)}
              label={`Open doctor profile, ${partner.name}, ${linkSubtitle(tiered, partner.specialty)}`}
              onPress={() => open({ type: "doctor", id: partner.id })}
            />
          ) : (
            <Text key={tiered.linkId} style={styles.muted}>{`${tiered.partnerName} (${linkSubtitle(tiered, null)}) is outside your directory.`}</Text>
          ),
        )}
        {chemist.pendingLinks.map((pending) => (
          <LinkPendingPill key={pending.id} partnerName={pending.partnerName} />
        ))}
      </ProfileCard>

      <StockHistorySection kind="chemist" id={chemist.id} />

      <LinkPickerModal
        visible={link.open}
        title="Link a doctor"
        candidatesFor={candidatesFor}
        submitting={link.submitting}
        error={link.error}
        onSubmit={(doctorId, tier) => link.submit(doctorId, chemist.id, tier)}
        onClose={link.close}
      />
      <ProfileFieldEditModal
        key={edit.session}
        action={edit.action}
        initial={edit.initial}
        saving={edit.saving}
        error={edit.error}
        onSave={edit.save}
        onClose={edit.close}
      />
    </ProfileScaffold>
  );
}

const styles = StyleSheet.create({
  muted: { ...typography.body, color: colors.textSecondary },
});

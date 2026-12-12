import { useCallback, useState } from "react";
import { LayoutAnimation, StyleSheet, Text } from "react-native";
import { useSinglePress } from "../../../hooks/use-single-press";
import { colors, typography } from "../../../theme/tokens";
import { canRequestLinkFromDoctor, eligibleChemistsForDoctor } from "../link-requests";
import type { DirectoryChemist } from "../models";
import { chemistsLinkedTo, isDispensing, type LinkedPartner } from "../profile";
import { canEditProfile, OFFLINE_ROW_NOTE } from "../profile-edit";
import {
  contactActions,
  contactRows,
  doctorDetails,
  doctorHero,
  linkDistanceLabel,
  linkedChemistsEmptyState,
  linkedRowSubtitle,
  linkSubtitle,
  orderLinked,
  splitLinked,
  statusPill,
  visitStats,
} from "../profile-view";
import { useDirectoryData } from "../use-directory-data";
import { useOpenProfile } from "../use-open-profile";
import { LinkPickerModal } from "./link-picker-modal";
import { ProfileCard, ProfileMessage, ProfileScaffold } from "./profile-chrome";
import { ContactCard } from "./profile-contact";
import { ProfileFieldEditModal } from "./profile-field-edit-modal";
import { DetailsGridCard, ExpandToggle, LinkButton, LinkedRow, LinkPendingPill, MetricsStrip, ProfileHeroCard } from "./profile-sections";
import { StockHistorySection } from "./stock-history-section";
import { useLinkFlow } from "./use-link-flow";
import { useProfileEdit } from "./use-profile-edit";

const EXPAND = LayoutAnimation.create(220, LayoutAnimation.Types.easeInEaseOut, LayoutAnimation.Properties.opacity);

/** Full-page Doctor profile: hero, contact card, visit metrics, practice details, linked chemists and the `+ Link` request. */
export function DoctorProfileScreen({ id }: { id: string }) {
  const { doctors, chemists, isLoading } = useDirectoryData();
  const open = useOpenProfile();
  const link = useLinkFlow("chemist");
  const showLink = useSinglePress(link.show);
  const [expanded, setExpanded] = useState(false);

  const doctor = doctors.find((candidate) => candidate.id === id) ?? null;
  const edit = useProfileEdit(doctor);

  const candidatesFor = useCallback((query: string) => (doctor === null ? [] : eligibleChemistsForDoctor(doctor, chemists, query)), [doctor, chemists]);

  if (doctor === null) {
    return <ProfileMessage eyebrow="Doctor Profile" loading={isLoading} message="This doctor is not in your directory any more." />;
  }

  const linked = orderLinked(chemistsLinkedTo(doctor, chemists));
  const { primary, extras } = splitLinked(linked);
  const dispensing = isDispensing(doctor, chemists);
  const canLink = canRequestLinkFromDoctor(doctor);
  const empty = linkedChemistsEmptyState(doctor);
  const canEdit = canEditProfile(doctor);
  const editNote = doctor.localSync ? OFFLINE_ROW_NOTE : null;
  const toggle = () => {
    LayoutAnimation.configureNext(EXPAND);
    setExpanded((current) => !current);
  };

  const renderLinked = ({ link: tiered, partner }: LinkedPartner<DirectoryChemist>) =>
    partner ? (
      <LinkedRow
        key={tiered.linkId}
        kind="chemist"
        title={partner.name}
        subtitle={linkedRowSubtitle(tiered, [partner.microAreaName])}
        tier={tiered.tier}
        distance={linkDistanceLabel(tiered.distanceMeters)}
        customerStatus={partner.customerStatus}
        label={`Open chemist profile, ${partner.name}, ${linkSubtitle(tiered, null)}`}
        onPress={() => open({ type: "chemist", id: partner.id })}
      />
    ) : (
      <Text key={tiered.linkId} style={styles.muted}>{`${tiered.partnerName} (${linkSubtitle(tiered, null)}) is outside your directory.`}</Text>
    );

  return (
    <ProfileScaffold eyebrow="Doctor Profile" status={statusPill(doctor.status, doctor.localSync)}>
      <ProfileHeroCard kind="doctor" hero={doctorHero(doctor, doctor.isDispensing)} />
      <ContactCard actions={contactActions(doctor)} rows={contactRows(doctor, canEdit)} onAction={edit.open} note={editNote} />
      <MetricsStrip tiles={visitStats(doctor)} />
      <DetailsGridCard title="Practice Details" details={doctorDetails(doctor, canEdit)} onAction={edit.open} note={editNote} />

      <ProfileCard
        title="Linked Chemists"
        right={canLink ? <LinkButton prominent={primary === null && doctor.pendingLinks.length === 0} onPress={showLink} label="Link a chemist for ASM approval" /> : null}
      >
        {primary === null ? <Text style={styles.muted}>{empty.message}</Text> : null}
        {primary === null && empty.hint ? <Text style={styles.muted}>{empty.hint}</Text> : null}
        {primary ? renderLinked(primary) : null}
        {expanded ? extras.map(renderLinked) : null}
        {extras.length > 0 ? <ExpandToggle count={extras.length} noun="chemist" expanded={expanded} onPress={toggle} /> : null}
        {doctor.pendingLinks.map((pending) => (
          <LinkPendingPill key={pending.id} partnerName={pending.partnerName} />
        ))}
      </ProfileCard>

      {dispensing ? <StockHistorySection kind="doctor" id={doctor.id} /> : null}

      <LinkPickerModal
        visible={link.open}
        title="Link a chemist"
        candidatesFor={candidatesFor}
        submitting={link.submitting}
        error={link.error}
        onSubmit={(chemistId, tier) => link.submit(doctor.id, chemistId, tier)}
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

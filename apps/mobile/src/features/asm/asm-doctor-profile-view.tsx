import { useState } from "react";
import { LayoutAnimation, StyleSheet, Text } from "react-native";
import { useTerritory } from "../../home/use-home-data";
import { colors, typography } from "../../theme/tokens";
import { ProfileCard, ProfileMessage, ProfileScaffold } from "../directory/components/profile-chrome";
import { ContactCard } from "../directory/components/profile-contact";
import { DetailsGridCard, ExpandToggle, LinkedRow, LinkPendingPill, MetricsStrip, ProfileHeroCard } from "../directory/components/profile-sections";
import { StockHistorySection } from "../directory/components/stock-history-section";
import type { DirectoryChemist } from "../directory/models";
import { chemistsLinkedTo, isDispensing, type LinkedPartner } from "../directory/profile";
import {
  contactActions,
  contactRows,
  doctorDetails,
  doctorHero,
  linkDistanceLabel,
  linkedChemistsEmptyState,
  orderLinked,
  splitLinked,
  visitStats,
} from "../directory/profile-view";
import { ASM_DIRECTORY_COPY, asmLinkedSubtitle, asmLinkSummary, asmPinView, asmProfileStatusMeta, asmTerritoryRows, resolveAsmBackFallback } from "./asm-directory";
import { AsmApprovalCard, AsmPinCard, AsmTerritoryCard } from "./asm-profile-sections";
import { useAsmDoctorProfile, useAsmOpenProfile } from "./use-asm-directory";

const EXPAND = LayoutAnimation.create(220, LayoutAnimation.Types.easeInEaseOut, LayoutAnimation.Properties.opacity);
const READ_ONLY = () => undefined;

/** Read-only Doctor profile for the ASM: approval status, contact, visits, practice, territory, linked chemists and the pin. */
export function AsmDoctorProfileView({ id }: { id: string }) {
  const { doctor, chemists, isLoading } = useAsmDoctorProfile(id);
  const open = useAsmOpenProfile();
  const territory = useTerritory().loaded?.data ?? null;
  const [expanded, setExpanded] = useState(false);
  const backFallback = resolveAsmBackFallback();

  if (doctor === null) {
    return <ProfileMessage eyebrow="Doctor Profile" loading={isLoading} message="This doctor is not in your directory." backFallback={backFallback} />;
  }

  const meta = asmProfileStatusMeta(doctor);
  const linked = orderLinked(chemistsLinkedTo(doctor, chemists));
  const { primary, extras } = splitLinked(linked);
  const showStock = isDispensing(doctor, chemists) && doctor.localSync === null;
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
        subtitle={asmLinkedSubtitle(tiered, [partner.microAreaName])}
        tier={tiered.tier}
        distance={linkDistanceLabel(tiered.distanceMeters)}
        customerStatus={partner.customerStatus}
        label={`Open chemist profile, ${partner.name}, ${asmLinkSummary(tiered, null)}`}
        onPress={() => open({ type: "chemist", id: partner.id })}
      />
    ) : (
      <Text key={tiered.linkId} style={styles.muted}>{`${tiered.partnerName} (${asmLinkSummary(tiered, null)}) is outside your directory.`}</Text>
    );

  return (
    <ProfileScaffold eyebrow="Doctor Profile" status={{ label: meta.label, active: meta.tone === "success" }} backFallback={backFallback}>
      <ProfileHeroCard kind="doctor" hero={doctorHero(doctor, doctor.isDispensing)} />
      <AsmApprovalCard meta={meta} />
      <ContactCard actions={contactActions(doctor)} rows={contactRows(doctor, false)} onAction={READ_ONLY} />
      <MetricsStrip tiles={visitStats(doctor)} />
      <DetailsGridCard title="Practice Details" details={doctorDetails(doctor, false)} onAction={READ_ONLY} />
      <AsmTerritoryCard rows={asmTerritoryRows(doctor, territory)} />

      <ProfileCard title="Linked Chemists">
        {primary === null ? <Text style={styles.muted}>{linkedChemistsEmptyState(doctor).message}</Text> : null}
        {primary ? renderLinked(primary) : null}
        {expanded ? extras.map(renderLinked) : null}
        {extras.length > 0 ? <ExpandToggle count={extras.length} noun="chemist" expanded={expanded} onPress={toggle} /> : null}
        {doctor.pendingLinks.map((pending) => (
          <LinkPendingPill key={pending.id} partnerName={pending.partnerName} caption={ASM_DIRECTORY_COPY.linkRequestCaption} />
        ))}
      </ProfileCard>

      {showStock ? <StockHistorySection kind="doctor" id={doctor.id} /> : null}
      <AsmPinCard pin={asmPinView(doctor)} />
    </ProfileScaffold>
  );
}

const styles = StyleSheet.create({
  muted: { ...typography.body, color: colors.textSecondary },
});

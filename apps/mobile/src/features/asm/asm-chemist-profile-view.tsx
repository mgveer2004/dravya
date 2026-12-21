import { StyleSheet, Text } from "react-native";
import { useTerritory } from "../../home/use-home-data";
import { colors, typography } from "../../theme/tokens";
import { ProfileCard, ProfileMessage, ProfileScaffold } from "../directory/components/profile-chrome";
import { ContactCard } from "../directory/components/profile-contact";
import { DetailsGridCard, LinkedRow, LinkPendingPill, MetricsStrip, ProfileHeroCard } from "../directory/components/profile-sections";
import { StockHistorySection } from "../directory/components/stock-history-section";
import { doctorsLinkedTo } from "../directory/profile";
import { chemistDetails, chemistHero, contactActions, contactRows, linkDistanceLabel, orderLinked, visitStats } from "../directory/profile-view";
import { ASM_DIRECTORY_COPY, asmLinkedSubtitle, asmLinkSummary, asmPinView, asmProfileStatusMeta, asmTerritoryRows, resolveAsmBackFallback } from "./asm-directory";
import { AsmApprovalCard, AsmPinCard, AsmTerritoryCard } from "./asm-profile-sections";
import { useAsmChemistProfile, useAsmOpenProfile } from "./use-asm-directory";

const READ_ONLY = () => undefined;

/** Read-only Chemist profile for the ASM: approval status, contact, visits, store, territory, linked doctors, stock and the pin. */
export function AsmChemistProfileView({ id }: { id: string }) {
  const { chemist, doctors, isLoading } = useAsmChemistProfile(id);
  const open = useAsmOpenProfile();
  const territory = useTerritory().loaded?.data ?? null;
  const backFallback = resolveAsmBackFallback();

  if (chemist === null) {
    return <ProfileMessage eyebrow="Chemist Profile" loading={isLoading} message="This chemist is not in your directory." backFallback={backFallback} />;
  }

  const meta = asmProfileStatusMeta(chemist);
  const linked = orderLinked(doctorsLinkedTo(chemist, doctors));

  return (
    <ProfileScaffold eyebrow="Chemist Profile" status={{ label: meta.label, active: meta.tone === "success" }} backFallback={backFallback}>
      <ProfileHeroCard kind="chemist" hero={chemistHero(chemist, linked.length === 0)} />
      <AsmApprovalCard meta={meta} />
      <ContactCard actions={contactActions(chemist)} rows={contactRows(chemist, false)} onAction={READ_ONLY} />
      <MetricsStrip tiles={visitStats(chemist)} />
      <DetailsGridCard title="Store Details" details={chemistDetails(chemist, false)} onAction={READ_ONLY} />
      <AsmTerritoryCard rows={asmTerritoryRows(chemist, territory)} />

      <ProfileCard title="Linked Doctors">
        {linked.length === 0 && chemist.pendingLinks.length === 0 ? <Text style={styles.muted}>Not linked to a doctor yet (independent chemist).</Text> : null}
        {linked.map(({ link: tiered, partner }) =>
          partner ? (
            <LinkedRow
              key={tiered.linkId}
              kind="doctor"
              title={partner.name}
              subtitle={asmLinkedSubtitle(tiered, [partner.specialty, partner.microAreaName])}
              tier={tiered.tier}
              distance={linkDistanceLabel(tiered.distanceMeters)}
              label={`Open doctor profile, ${partner.name}, ${asmLinkSummary(tiered, partner.specialty)}`}
              onPress={() => open({ type: "doctor", id: partner.id })}
            />
          ) : (
            <Text key={tiered.linkId} style={styles.muted}>{`${tiered.partnerName} (${asmLinkSummary(tiered, null)}) is outside your directory.`}</Text>
          ),
        )}
        {chemist.pendingLinks.map((pending) => (
          <LinkPendingPill key={pending.id} partnerName={pending.partnerName} caption={ASM_DIRECTORY_COPY.linkRequestCaption} />
        ))}
      </ProfileCard>

      {chemist.localSync === null ? <StockHistorySection kind="chemist" id={chemist.id} /> : null}
      <AsmPinCard pin={asmPinView(chemist)} />
    </ProfileScaffold>
  );
}

const styles = StyleSheet.create({
  muted: { ...typography.body, color: colors.textSecondary },
});

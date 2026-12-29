import { formatDate, toIsoDate } from '@/lib/time';
import { Card, DefinitionList, Disclosure, GlossaryTerm } from '@/lib/ui';
import { formatCount, sentence } from '@/lib/wording';

import type { ResearchResult } from '@/lib/ai-exchange';
import type { Preview } from '@/lib/imports';
import type { ReactNode } from 'react';

type TypeNames = Readonly<Record<string, string>>;

type Coverage = Preview['coverage'];

type TypeDistribution = Preview['distribution'][number];

/** The name of a type, which the caller gives for every type that the preview holds. */
function typeName(typeNames: TypeNames, eventTypeId: string): string {
  const name = typeNames[eventTypeId];
  if (name === undefined) {
    throw new Error(`No name for the event type ${eventTypeId}.`);
  }
  return name;
}

/** A subsection of a block, under the block's own title (IHM-61). */
function Section({ title, children }: Readonly<{ title: string; children: ReactNode }>): ReactNode {
  return (
    <section className="flex flex-col gap-2" aria-label={title}>
      <h3 className="text-base leading-snug font-semibold">{title}</h3>
      {children}
    </section>
  );
}

/** What the import retains of each requested type, or that it retains nothing (IMP-10). */
function RetainedPeriods({
  periods,
  typeNames,
}: Readonly<{ periods: Coverage['retainedPeriods']; typeNames: TypeNames }>): ReactNode {
  if (periods.length === 0) {
    return <p>{sentence('imports.previewCoverageNothingCovered')}</p>;
  }
  return (
    <DefinitionList
      items={periods.map(({ eventTypeId, startOn, endOn }) => ({
        term: typeName(typeNames, eventTypeId),
        details: sentence('backtests.requestPeriod', {
          start: formatDate(toIsoDate(startOn)),
          end: formatDate(toIsoDate(endOn)),
        }),
      }))}
    />
  );
}

/** A gap of one type: from a day, or from his first NBA game while its date is unknown (CL-IMP-09). */
function gapText({ startOn, endOn }: Coverage['coverageGaps'][number], type: string): string {
  const end = formatDate(toIsoDate(endOn));
  return startOn === undefined
    ? sentence('backtests.uncoveredFromFirstGame', { type, end })
    : sentence('backtests.uncoveredSince', { type, start: formatDate(toIsoDate(startOn)), end });
}

/** The requested days that the import leaves uncovered, or that there are none (IMP-10, IHM-56). */
function Gaps({
  gaps,
  typeNames,
}: Readonly<{ gaps: Coverage['coverageGaps']; typeNames: TypeNames }>): ReactNode {
  if (gaps.length === 0) {
    return <p>{sentence('imports.previewCoverageNoGap')}</p>;
  }
  return (
    <ul className="flex flex-col gap-2">
      {gaps.map((gap) => (
        <li key={`${gap.eventTypeId} ${gap.endOn}`}>
          {gapText(gap, typeName(typeNames, gap.eventTypeId))}
        </li>
      ))}
    </ul>
  );
}

/** The counts of one type: its seasons, zeros included, then the seasons to confirm (CL-IMP-36). */
function TypeSeasons({
  name,
  seasons,
  toConfirm,
}: Readonly<{ name: string }> & Omit<TypeDistribution, 'eventTypeId'>): ReactNode {
  const rows = [
    ...seasons.map(({ season, count }) => ({ term: season, details: formatCount(count) })),
    ...toConfirm.map(({ candidates, count }) => ({
      term: sentence('imports.previewCoverageSeasonToConfirm', {
        earlier: candidates[0],
        later: candidates[1],
      }),
      details: formatCount(count),
    })),
  ];
  return (
    <Section title={name}>
      {rows.length === 0 ? (
        <p>{sentence('imports.previewCoverageSeasonsUnknown')}</p>
      ) : (
        <DefinitionList items={rows} />
      )}
    </Section>
  );
}

/**
 * The events to add by type and season, so that an empty season shows what the research
 * missed (IMP-22, H-01), or that there is nothing to add (IHM-56).
 */
function Distribution({
  distribution,
  typeNames,
}: Readonly<{ distribution: Preview['distribution']; typeNames: TypeNames }>): ReactNode {
  const rows = distribution.flatMap(({ seasons, toConfirm }) => [...seasons, ...toConfirm]);
  if (rows.every(({ count }) => count === 0)) {
    return <p>{sentence('imports.previewCoverageNothingToAdd')}</p>;
  }
  return (
    <div className="flex flex-col gap-4">
      {distribution.map(({ eventTypeId, seasons, toConfirm }) => (
        <TypeSeasons
          key={eventTypeId}
          name={typeName(typeNames, eventTypeId)}
          seasons={seasons}
          toConfirm={toConfirm}
        />
      ))}
    </div>
  );
}

/**
 * The coverage that the import retains, its gaps and, folded, the events to add by type and
 * season (IMP-10, IMP-22, CL-IMP-36).
 */
export function PreviewCoverage({
  coverage,
  distribution,
  typeNames,
}: Readonly<{
  coverage: Coverage;
  distribution: Preview['distribution'];
  typeNames: TypeNames;
}>): ReactNode {
  return (
    <Card title={<GlossaryTerm term="coverage" />}>
      <Section title={sentence('imports.previewCoverageCovered')}>
        <RetainedPeriods periods={coverage.retainedPeriods} typeNames={typeNames} />
      </Section>
      <Section title={sentence('imports.previewCoverageGaps')}>
        <Gaps gaps={coverage.coverageGaps} typeNames={typeNames} />
      </Section>
      <Disclosure summary={sentence('imports.previewCoverageDistribution')}>
        <Distribution distribution={distribution} typeNames={typeNames} />
      </Disclosure>
    </Card>
  );
}

/** The parts of a lead that it has, each under its label. */
function leadFacts(lead: ResearchResult['unverifiedLeads'][number]) {
  return [
    { term: sentence('imports.previewCoverageTypeAsWritten'), details: lead.eventType },
    { term: sentence('imports.previewCoveragePeriod'), details: lead.approximatePeriod },
    { term: sentence('interface.description'), details: lead.description },
    { term: sentence('imports.previewCoverageLeadReason'), details: lead.reason },
  ].filter(({ details }) => details !== undefined);
}

/**
 * The leads that no `lead_ignored` warning names, each under its position in the result,
 * which is what a warning names (IMP-15).
 */
function UnverifiedLeads({
  leads,
  warnings,
}: Readonly<{
  leads: ResearchResult['unverifiedLeads'];
  warnings: Preview['leadsAndLimitations']['warnings'];
}>): ReactNode {
  const ignored = new Set(
    warnings.filter(({ kind }) => kind === 'lead_ignored').map(({ detail }) => detail),
  );
  const shown = leads
    .map((lead, index) => ({ lead, position: index + 1 }))
    .filter(({ position }) => !ignored.has(position));
  if (shown.length === 0) {
    return <p>{sentence('imports.previewCoverageNoLead')}</p>;
  }
  return (
    <ol className="flex list-decimal flex-col gap-4 pl-6">
      {shown.map(({ lead, position }) => (
        <li key={position} value={position}>
          <DefinitionList items={leadFacts(lead)} />
        </li>
      ))}
    </ol>
  );
}

/** The limitations that the import keeps, equal texts included (IMP-15). */
function Limitations({ texts }: Readonly<{ texts: readonly string[] }>): ReactNode {
  if (texts.length === 0) {
    return <p>{sentence('imports.previewCoverageNoLimitation')}</p>;
  }
  const items = texts.map((text, index) => ({ key: String(index), text }));
  return (
    <ul className="flex list-disc flex-col gap-2 pl-6">
      {items.map(({ key, text }) => (
        <li key={key}>{text}</li>
      ))}
    </ul>
  );
}

/**
 * The unverified leads and the limitations that the AI declared, folded and read-only
 * (IMP-22). Their texts are written as plain text (IMP-16).
 */
export function LeadsAndLimitations({
  leads,
  checks,
}: Readonly<{
  leads: ResearchResult['unverifiedLeads'];
  checks: Preview['leadsAndLimitations'];
}>): ReactNode {
  return (
    <Card>
      <Disclosure summary={sentence('imports.previewCoverageLeadsAndLimitations')}>
        <div className="flex flex-col gap-6 wrap-anywhere">
          <Section title={sentence('imports.previewCoverageUnverifiedLeads')}>
            <UnverifiedLeads leads={leads} warnings={checks.warnings} />
          </Section>
          <Section title={sentence('imports.previewCoverageLimitations')}>
            <Limitations texts={checks.limitations} />
          </Section>
        </div>
      </Disclosure>
    </Card>
  );
}

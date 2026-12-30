import { paths } from '@/lib/navigation';
import { formatDate, toIsoDate, userDay } from '@/lib/time';
import { GlossaryTerm, StatusPill, Table, TextLink } from '@/lib/ui';
import { definition, formatCount, label, sentence, valueLabel } from '@/lib/wording';

import { acceptProposal, updateRequest } from './backtest-block-actions';
import { AcceptForm, UpdateForm } from './backtest-block-forms';

import type { ProposalAcceptance } from './backtest-block-actions';
import type {
  CoveragePeriod,
  PlayerRequest,
  SupplementProposal,
  TypeCoverageEntry,
  UncoveredType,
} from '@/lib/backtests';
import type { ImportHistoryEntry, RemainingRefusal } from '@/lib/imports';
import type { IsoDate } from '@/lib/time';
import type { ReactNode } from 'react';

/** The heading of a section of the block, under the block's own (IHM-61). */
function SectionHeading({ children }: Readonly<{ children: ReactNode }>): ReactNode {
  return <h3 className="text-base leading-snug font-semibold">{children}</h3>;
}

/**
 * The player's requests, newest first, each with its reference, which opens it, its kind,
 * its trigger, its status and its creation day in the owner's zone (BKT-10, BKT-13).
 */
export function RequestsSection({
  requests,
  zone,
}: Readonly<{ requests: readonly PlayerRequest[]; zone: string }>): ReactNode {
  if (requests.length === 0) {
    return null;
  }
  const title = sentence('interface.backtestRequests');
  return (
    <section className="flex flex-col gap-2" aria-label={title}>
      <SectionHeading>
        <GlossaryTerm term="backtestRequest" label={title} />
      </SectionHeading>
      <Table
        caption={title}
        columns={[
          { key: 'reference', header: sentence('backtests.requestReference') },
          { key: 'kind', header: sentence('backtests.requestKind') },
          { key: 'trigger', header: sentence('backtests.requestTrigger') },
          { key: 'status', header: sentence('backtests.requestStatus') },
          { key: 'created', header: sentence('backtests.requestCreatedOn') },
        ]}
        rows={requests.map((request) => ({
          key: String(request.id),
          cells: {
            reference: <TextLink href={paths.request(request.id)} label={request.reference} />,
            kind: valueLabel('BacktestRequestKind', request.kind),
            trigger: valueLabel('BacktestRequestTrigger', request.trigger),
            status: <StatusPill label={label('BacktestRequestStatus', request.status)} />,
            created: formatDate(userDay(request.createdAt, zone)),
          },
        }))}
      />
    </section>
  );
}

/** A covered period with the sheet version it was researched under (BKT-10, TAX-23). */
const periodText = (period: CoveragePeriod): string =>
  sentence('backtests.coveredPeriod', {
    start: formatDate(toIsoDate(period.startOn)),
    end: formatDate(toIsoDate(period.endOn)),
    version: formatCount(period.sheetVersionNumber),
  });

/** What the coverage says of one type: not covered, covered only under an earlier version, its periods. */
function coverageLines(entry: TypeCoverageEntry): readonly string[] {
  if (!entry.isIncluded) {
    return [sentence('backtests.notCovered')];
  }
  const periods = entry.coveredPeriods.map((period) => periodText(period));
  return entry.isCoveredUnderEarlierVersion
    ? [sentence('backtests.coveredUnderEarlierVersion'), ...periods]
    : periods;
}

/**
 * The coverage of every validated research type, in the order of the taxonomy: the types not
 * covered, those covered only under an earlier sheet version, and each covered period with
 * its sheet version (BKT-10, CL-BKT-05).
 */
export function CoverageSection({
  coverage,
}: Readonly<{ coverage: readonly TypeCoverageEntry[] }>): ReactNode {
  if (coverage.length === 0) {
    return null;
  }
  return (
    <section className="flex flex-col gap-2" aria-label={definition('coverage').label}>
      <SectionHeading>
        <GlossaryTerm term="coverage" />
      </SectionHeading>
      <ul className="flex flex-col gap-3">
        {coverage.map((entry) => (
          <li key={entry.eventTypeId} className="flex flex-col gap-1">
            <TextLink href={paths.typeSheet(entry.eventTypeId)} label={entry.name} />
            <ul className="flex flex-col gap-1 text-ink-muted">
              {coverageLines(entry).map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          </li>
        ))}
      </ul>
    </section>
  );
}

/**
 * The player's import history, newest first: each saved import with its number, its day,
 * its request, which the sentence opens (IHM-17), and what it added, recognized as
 * duplicates, ignored, refused or deleted (IMP-31, CL-IMP-18).
 */
export function ImportsSection({
  imports,
  zone,
}: Readonly<{ imports: readonly ImportHistoryEntry[]; zone: string }>): ReactNode {
  if (imports.length === 0) {
    return null;
  }
  const title = sentence('backtests.importHistory');
  return (
    <section className="flex flex-col gap-2" aria-label={title}>
      <SectionHeading>{title}</SectionHeading>
      <ul className="flex flex-col gap-3">
        {imports.map((entry) => (
          <li key={entry.importId} className="flex flex-col gap-1">
            <TextLink
              href={paths.request(entry.backtestRequestId)}
              label={sentence('backtests.importOf', {
                n: formatCount(entry.sequenceNumber),
                date: formatDate(userDay(entry.importedAt, zone)),
                reference: entry.requestReference,
              })}
            />
            <span className="text-ink-muted">
              {sentence('backtests.importTally', {
                added: formatCount(entry.tally.added),
                duplicates: formatCount(entry.tally.duplicatesNotAdded),
                ignored: formatCount(entry.tally.ignored),
                refused: formatCount(entry.tally.refused),
                deleted: formatCount(entry.tally.deletedByReplacement),
              })}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** A request with the events refused at its last import. */
export type RequestRefusals = Readonly<{
  request: PlayerRequest;
  refusals: readonly RemainingRefusal[];
}>;

/** A refused event by its rank, its type and its date as the result wrote them. */
const refusalText = (refusal: RemainingRefusal): string =>
  sentence('backtests.refusalLine', {
    position: formatCount(refusal.position),
    type: refusal.eventTypeAsRead ?? sentence('backtests.notProvided'),
    date: refusal.dateAsRead ?? sentence('backtests.notProvided'),
  });

/**
 * The remaining refusals of each imported request that has some, those of its last import,
 * which the backtest lacks until they are corrected and imported again (IMP-24, H-IMP-12).
 */
export function RefusalsSection({
  requests,
}: Readonly<{ requests: readonly RequestRefusals[] }>): ReactNode {
  if (requests.length === 0) {
    return null;
  }
  return (
    <section className="flex flex-col gap-2" aria-label={definition('remainingRefusals').label}>
      <SectionHeading>
        <GlossaryTerm term="remainingRefusals" />
      </SectionHeading>
      <ul className="flex flex-col gap-3">
        {requests.map(({ request, refusals }) => (
          <li key={request.id} className="flex flex-col gap-1">
            <TextLink href={paths.request(request.id)} label={request.reference} />
            <ul className="flex flex-col gap-1 text-ink-muted">
              {refusals.map((refusal) => (
                <li key={refusal.position}>{refusalText(refusal)}</li>
              ))}
            </ul>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** A type of the supplement after an incomplete import, from its first uncovered day to `today`. */
function uncoveredText({ eventType, firstUncoveredOn }: UncoveredType, today: IsoDate): string {
  const end = formatDate(today);
  return firstUncoveredOn === null
    ? sentence('backtests.uncoveredFromFirstGame', { type: eventType.name, end })
    : sentence('backtests.uncoveredSince', {
        type: eventType.name,
        start: formatDate(toIsoDate(firstUncoveredOn)),
        end,
      });
}

/** A line of a proposal, with the type that it names, whose sheet it opens (IHM-17). */
type ProposalLine = Readonly<{ typeId: string; text: string }>;

/** What a proposal asks: one type over the whole career, or the types an import left uncovered. */
function proposalLines(proposal: SupplementProposal, today: IsoDate): readonly ProposalLine[] {
  if (proposal.proposal === 'type') {
    const { id, name } = proposal.eventType;
    return [{ typeId: id, text: sentence('backtests.typeSupplement', { type: name }) }];
  }
  return proposal.types.map((type) => ({
    typeId: type.eventType.id,
    text: uncoveredText(type, today),
  }));
}

/** What the block accepts of a proposal. */
const acceptanceOf = (proposal: SupplementProposal): ProposalAcceptance =>
  proposal.proposal === 'type'
    ? { proposal: 'type', eventTypeId: proposal.eventType.id, playerId: proposal.player.id }
    : { proposal: 'incomplete_import', playerId: proposal.player.id };

/** The version of the request to do that an update offer sends, read with the block. */
export type UpdateVersion = Readonly<{ requestId: number; version: number }>;

/** What the owner can do with a proposal: accept it, update the request to do, or wait for it (CL-BKT-26). */
function ProposalAction({
  proposal,
  update,
}: Readonly<{ proposal: SupplementProposal; update: UpdateVersion | null }>): ReactNode {
  const { offer, player } = proposal;
  if (offer.action === 'create') {
    return <AcceptForm action={acceptProposal} acceptance={acceptanceOf(proposal)} />;
  }
  const link = <TextLink href={paths.request(offer.request.id)} label={offer.request.reference} />;
  // The version read is that of the player's one request to do (BKT-07), which every offer
  // to update or to wait names; only an offer to update shows the update.
  if (update !== null && offer.action === 'update') {
    return (
      <>
        {link}
        <UpdateForm
          action={updateRequest}
          playerId={player.id}
          requestId={update.requestId}
          version={update.version}
        />
      </>
    );
  }
  return (
    <>
      {link}
      <p className="text-ink-muted">{sentence('backtests.supplementWaits')}</p>
    </>
  );
}

/**
 * The supplements proposed for the player (BKT-05, BKT-06, CL-BKT-25, CL-BKT-26): each type
 * that his coverage lacks over his whole career, then the types that an import left
 * uncovered up to `today`, the owner's day of the read; each to accept, or, while he has a
 * request to do, that request to update when the update adds the type, otherwise waiting
 * until it is imported or canceled.
 */
export function SupplementsSection({
  proposals,
  today,
  update,
}: Readonly<{
  proposals: readonly SupplementProposal[];
  today: IsoDate;
  update: UpdateVersion | null;
}>): ReactNode {
  if (proposals.length === 0) {
    return null;
  }
  const title = sentence('backtests.proposedSupplements');
  return (
    <section className="flex flex-col gap-2" aria-label={title}>
      <SectionHeading>{title}</SectionHeading>
      <ul className="flex flex-col gap-4">
        {proposals.map((proposal) => (
          <li
            key={proposal.proposal === 'type' ? proposal.eventType.id : 'incomplete_import'}
            className="flex flex-col gap-2"
          >
            <ul className="flex flex-col gap-1">
              {proposalLines(proposal, today).map(({ typeId, text }) => (
                <li key={typeId}>
                  <TextLink href={paths.typeSheet(typeId)} label={text} />
                </li>
              ))}
            </ul>
            <ProposalAction proposal={proposal} update={update} />
          </li>
        ))}
      </ul>
    </section>
  );
}

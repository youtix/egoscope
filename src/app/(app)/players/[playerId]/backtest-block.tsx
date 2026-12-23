import { io } from 'next/cache';

import { coverage, get, isProfiled, proposedSupplements, requestsOfPlayer } from '@/lib/backtests';
import { getDb, isUuid } from '@/lib/db';
import { history, remainingRefusals } from '@/lib/imports';
import { paths } from '@/lib/navigation';
import { getParam } from '@/lib/params';
import { get as getPlayer, statusGates } from '@/lib/players';
import { now, userDay } from '@/lib/time';
import { Card, EmptyState, GlossaryTerm, TextLink } from '@/lib/ui';
import { definition, sentence, valueLabel } from '@/lib/wording';

import { requestBacktest } from './backtest-block-actions';
import { RequestForm } from './backtest-block-forms';
import {
  CoverageSection,
  ImportsSection,
  RefusalsSection,
  RequestsSection,
  SupplementsSection,
} from './backtest-block-sections';

import type { RequestRefusals, UpdateVersion } from './backtest-block-sections';
import type { PlayerRequest, SupplementProposal, TypeCoverageEntry } from '@/lib/backtests';
import type { Database } from '@/lib/db';
import type { ImportHistoryEntry } from '@/lib/imports';
import type { EpochMs, IsoDate } from '@/lib/time';
import type { ReactNode } from 'react';

/** What the block shows of a followed player. */
type BlockData = Readonly<{
  playerId: string;
  /** Whether "Request a backtest" is offered: never for a withdrawn player (BKT-01). */
  canRequest: boolean;
  isProfiled: boolean;
  zone: string;
  /** The owner's day of the read, which ends the periods of an incomplete import's supplement. */
  today: IsoDate;
  requests: readonly PlayerRequest[];
  covered: readonly TypeCoverageEntry[];
  imports: readonly ImportHistoryEntry[];
  refusals: readonly RequestRefusals[];
  proposals: readonly SupplementProposal[];
  update: UpdateVersion | null;
}>;

/** The imported requests that keep refused events from their last import (IMP-24, H-IMP-12). */
async function refusalsOf(
  db: Database,
  requests: readonly PlayerRequest[],
): Promise<readonly RequestRefusals[]> {
  const imported = requests.filter((request) => request.status === 'imported');
  const read = await Promise.all(
    imported.map(async (request) => ({
      request,
      refusals: await remainingRefusals(db, request.id),
    })),
  );
  return read.filter((entry) => entry.refusals.length > 0);
}

/** The version of the request to do that a proposal offers to update, which the update sends (CL-IHM-18). */
async function updateVersion(
  db: Database,
  proposals: readonly SupplementProposal[],
  at: EpochMs,
): Promise<UpdateVersion | null> {
  // The offer to update the player's request to do with a proposed supplement (BKT-05).
  type UpdateOffer = Extract<SupplementProposal['offer'], Readonly<{ request: unknown }>> &
    Readonly<{ action: 'update' }>;
  const offer = proposals
    .map((proposal) => proposal.offer)
    .find((one): one is UpdateOffer => one.action === 'update');
  const request = offer === undefined ? null : await get(db, offer.request.id, at);
  return request === null ? null : { requestId: request.id, version: request.rowVersion };
}

/** Everything the block shows of the player `playerId`, or null when no player has it. */
async function blockData(db: Database, playerId: string): Promise<BlockData | null> {
  // The reads of the requests and of the proposals take the instant of the request.
  await io();
  const at = now();
  const player = await getPlayer(db, playerId);
  if (player === null) {
    return null;
  }
  const [requests, covered, profiled, imports, proposals, zone] = await Promise.all([
    requestsOfPlayer(db, playerId),
    coverage(db, playerId),
    isProfiled(db, playerId),
    history(db, playerId),
    proposedSupplements(db, { playerId }),
    getParam(db, 'display.timeZone'),
  ]);
  return {
    playerId,
    canRequest: statusGates(player.status).manualBacktestRequests,
    isProfiled: profiled,
    zone,
    today: userDay(at, zone),
    requests,
    covered,
    imports,
    refusals: await refusalsOf(db, requests),
    proposals,
    update: await updateVersion(db, proposals, at),
  };
}

/**
 * "Request a backtest", for a player who is not withdrawn (BKT-01): before any research type
 * is validated, unavailable with the explanation and a link to the types (BKT-02, CL-BKT-03).
 */
function RequestAction({ data }: Readonly<{ data: BlockData }>): ReactNode {
  if (!data.canRequest) {
    return null;
  }
  // The coverage lists every validated research type, so none is validated when it is empty.
  const hasResearchType = data.covered.length > 0;
  return (
    <div className="flex flex-col gap-2">
      <RequestForm
        action={requestBacktest}
        playerId={data.playerId}
        isProfiled={data.isProfiled}
        {...(!hasResearchType && { disabledReason: sentence('backtests.noRequestPossible') })}
      />
      {!hasResearchType && (
        <TextLink href={paths.types()} label={sentence('backtests.openTypes')} />
      )}
    </div>
  );
}

/**
 * The backtest block of the player page (BKT-01, BKT-02, BKT-05 to BKT-07, BKT-10, IMP-24,
 * IMP-31, IHM-56): "no backtest yet" with "Request a backtest" for a player without one,
 * otherwise his situation and the choice between "Fill gaps" and "Redo"; his requests with
 * their state and trigger; his coverage by type and period with its sheet versions; his
 * import history; the remaining refusals of each request; and the supplements proposed for
 * him, to accept, to take into his request to do, or waiting for it. Nothing for an
 * identifier that names no player.
 */
export async function BacktestBlock({
  playerId,
}: Readonly<{ playerId: string }>): Promise<ReactNode> {
  if (!isUuid(playerId)) {
    // A malformed identifier names no player, and would make Postgres throw.
    return null;
  }
  const database = await getDb();
  if (!database.ok) {
    throw new Error(`The backtest block cannot be read: ${database.error.kind}.`);
  }
  const data = await blockData(database.db, playerId);
  if (data === null) {
    return null;
  }
  return (
    <section aria-label={definition('backtest').label}>
      <Card>
        <h2 className="text-lg leading-snug font-semibold">
          <GlossaryTerm term="backtest" />
        </h2>
        {data.isProfiled ? (
          <>
            <p>
              <GlossaryTerm
                term="profiledPlayer"
                label={valueLabel('PlayerCoverageSituation', 'profiled')}
              />
            </p>
            <RequestAction data={data} />
          </>
        ) : (
          <EmptyState
            title={valueLabel('PlayerCoverageSituation', 'unprofiled')}
            reason={sentence(
              data.canRequest
                ? 'backtests.unprofiledReason'
                : 'backtests.unprofiledWithdrawnReason',
            )}
            action={<RequestAction data={data} />}
            headingLevel="h3"
          />
        )}
        <RequestsSection requests={data.requests} zone={data.zone} />
        <CoverageSection coverage={data.covered} />
        <ImportsSection imports={data.imports} zone={data.zone} />
        <RefusalsSection requests={data.refusals} />
        <SupplementsSection proposals={data.proposals} today={data.today} update={data.update} />
      </Card>
    </section>
  );
}

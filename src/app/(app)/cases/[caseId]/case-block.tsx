import { notFound } from 'next/navigation';
import { cache } from 'react';
import { z } from 'zod';

import { getDb } from '@/lib/db';
import { getParam } from '@/lib/params';
import { getCase, isRecalculating } from '@/lib/sensitivity';
import { getType } from '@/lib/taxonomy';
import { formatGameTime, formatInstant, formatZoneStatement } from '@/lib/time';
import { Badge, Card, GlossaryTerm, StatusPill } from '@/lib/ui';
import { definition, label, sentence, valueLabel } from '@/lib/wording';

import { decideCase, keepFlaggedCase } from './case-block-actions';
import { CaseCalculation } from './case-block-calculation';
import { CaseCriteria, CaseFlags } from './case-block-criteria';
import { CaseEvents } from './case-block-events';
import { factOf, Facts, NamedCard, Part } from './case-block-facts';
import { CaseDecisions, CaseHistory } from './case-block-records';
import { CaseDecisionForm, ReviewFlagForms } from './case-decision-form';

import type { CoOccurringTypes } from './case-block-criteria';
import type { Fact } from './case-block-facts';
import type { Database } from '@/lib/db';
import type { CaseDetail, MeasuredGame } from '@/lib/sensitivity';
import type { TypeRef } from '@/lib/taxonomy';
import type { ReactElement, ReactNode } from 'react';

// A case number as an address writes it, and the largest that an integer identifier
// holds: any other segment names no case (CL-IHM-19).
const CASE_NUMBER = /^[1-9]\d*$/u;
const LARGEST_IDENTIFIER = 2_147_483_647;
// The other types of a co-occurring case, as its criterion stores them (SEN-06).
const CO_OCCURRING = z.object({ coOccurringTypeIds: z.array(z.string()) });

/** The database of the request and the owner's zone, read once for the header and the block (IHM-14, CL-IHM-04). */
const screenContext = cache(async (): Promise<Readonly<{ db: Database; zone: string }>> => {
  const database = await getDb();
  if (!database.ok) {
    throw new Error(`The case detail cannot reach the database: ${database.error.kind}.`);
  }
  return { db: database.db, zone: await getParam(database.db, 'display.timeZone') };
});

/** The statement at the top of the case detail of the zone its times are written in, "Times in Paris time" (CL-IHM-04). */
export async function caseZoneStatement(): Promise<string> {
  const { zone } = await screenContext();
  return formatZoneStatement(zone);
}

/** The case that the address names, or null when it names none (CL-IHM-19). */
async function caseOf(db: Database, segment: string): Promise<CaseDetail | null> {
  const id = Number(segment);
  return CASE_NUMBER.test(segment) && id <= LARGEST_IDENTIFIER ? getCase(db, id) : null;
}

/** The types `ids`, each with its sheet name, a type that no longer resolves left out (SEN-06). */
async function typeNamesOf(db: Database, ids: readonly string[]): Promise<readonly TypeRef[]> {
  const types = await Promise.all(ids.map(async (id) => getType(db, id)));
  return types.filter((type) => type !== null).map(({ id, sheet }) => ({ id, name: sheet.name }));
}

/**
 * The other types whose cases share the case's game, each by its identifier and its name
 * (SEN-06, CL-SEN-06): as its co-occurring criterion recorded them when it was met, and
 * as the cases stand now, whatever the parameter that makes a co-occurring case doubtful.
 */
async function coOccurringTypesOf(db: Database, detail: CaseDetail): Promise<CoOccurringTypes> {
  const criterion = detail.criteria.find(({ criterion: name }) => name === 'co_occurring');
  const recorded =
    criterion === undefined
      ? []
      : CO_OCCURRING.parse(criterion.triggeringValues).coOccurringTypeIds;
  return {
    recorded: await typeNamesOf(db, recorded),
    current: await typeNamesOf(db, detail.coOccurringTypeIds),
  };
}

/** The measured game in full, with its US date when it differs, and its opponent when his line or his team history names his team (CL-IHM-04, CL-IHM-07). */
function measuredGameOf(game: MeasuredGame, zone: string): ReactElement {
  return (
    <>
      <span>{formatGameTime(game, zone, 'full')}</span>
      {game.opponent !== null && <span>{sentence('sensitivity.againstTeam', game.opponent)}</span>}
    </>
  );
}

/** The reference instant in full with its origin, or the origin alone for an event known in advance (SEN-01, SEN-02, CL-SEN-02). */
function referenceInstantOf(detail: CaseDetail, zone: string): ReactElement | string {
  const origin = valueLabel('ReferenceInstantOrigin', detail.referenceInstantOrigin);
  if (detail.referenceInstantAt === null) {
    return origin;
  }
  return (
    <span className="flex flex-wrap items-center gap-2">
      <span>{formatInstant(detail.referenceInstantAt, zone, 'full')}</span>
      <Badge label={origin} />
    </span>
  );
}

/** What the case is: its origin in full, its status with its reason, its reference instant and its measured game (IHM-25, IHM-46, SEN-07). */
function summaryOf(detail: CaseDetail, zone: string): readonly Fact[] {
  return [
    {
      key: 'origin',
      term: sentence('sensitivity.caseOrigin'),
      details: valueLabel('CaseOrigin', detail.origin),
    },
    {
      key: 'status',
      term: sentence('sensitivity.caseStatus'),
      details: <StatusPill label={label('CaseStatus', detail.status)} />,
    },
    ...factOf(
      { key: 'reason', term: sentence('sensitivity.statusReason') },
      detail.statusReason,
      (reason) => valueLabel('CaseStatusReason', reason),
    ),
    {
      key: 'reference',
      term: <GlossaryTerm term="referenceInstant" />,
      details: referenceInstantOf(detail, zone),
    },
    ...factOf(
      { key: 'game', term: <GlossaryTerm term="measuredGame" /> },
      detail.measuredGame,
      (game) => measuredGameOf(game, zone),
    ),
  ];
}

/**
 * What the owner can do on the case (SEN-16, SEN-17, IHM-25): each review flag he has not
 * looked at yet; the notice of a recalculation that covers its profile, on a case that takes
 * no decision too, since its status above may wait for the same job (CL-SEN-16); and the
 * decision that the case can take now, or why it takes none.
 */
async function decisionPartOf(db: Database, detail: CaseDetail): Promise<ReactElement> {
  const { id, playerId, eventTypeId, possibleDecision, reviewFlags, rowVersion } = detail;
  return (
    <>
      <ReviewFlagForms
        action={keepFlaggedCase}
        caseId={id}
        flags={reviewFlags
          .filter(({ acknowledgedAt }) => acknowledgedAt === null)
          .map(({ id: flagId, flag }) => ({ id: flagId, label: valueLabel('ReviewFlag', flag) }))}
      />
      {(await isRecalculating(db, playerId, eventTypeId)) && (
        <StatusPill label={sentence('sensitivity.recalculationInProgress')} tone="info" />
      )}
      <NamedCard title={sentence('sensitivity.yourDecision')}>
        {possibleDecision === null ? (
          <p>{sentence('sensitivity.caseTakesNoDecision')}</p>
        ) : (
          <CaseDecisionForm
            action={decideCase}
            caseId={id}
            kind={possibleDecision}
            version={rowVersion}
          />
        )}
      </NamedCard>
    </>
  );
}

/**
 * The case block of the case detail (IHM-25, IHM-46, IHM-52, SEN-06, SEN-10, SEN-16 to
 * SEN-18, CL-SEN-11, CL-VUE-15): the case's origin, status and reference instant; its
 * events with their sources or derived game and their context indications with their
 * origin; the three numbers of its gap with the minutes behind them; its criteria with
 * their triggering values; its review flags and mentions; its manual decisions, with the
 * form that excludes or reinstates it, or why it takes no decision; its history. An address
 * that names no case shows "This item no longer exists" (CL-IHM-19).
 */
export async function CaseBlock({ caseId }: Readonly<{ caseId: string }>): Promise<ReactNode> {
  const { db, zone } = await screenContext();
  const detail = await caseOf(db, caseId);
  if (detail === null) {
    notFound();
  }
  const coOccurringTypes = await coOccurringTypesOf(db, detail);
  return (
    <div className="flex flex-col gap-6">
      <Part name={definition('case').label}>
        <Card>
          <Facts facts={summaryOf(detail, zone)} />
        </Card>
      </Part>
      <CaseEvents events={detail.events} zone={zone} />
      <CaseCalculation detail={detail} />
      <CaseCriteria detail={detail} coOccurringTypes={coOccurringTypes.recorded} />
      <CaseFlags detail={detail} coOccurringTypes={coOccurringTypes.current} />
      <CaseDecisions decisions={detail.decisions} zone={zone} />
      {await decisionPartOf(db, detail)}
      <CaseHistory history={detail.history} measuredGame={detail.measuredGame} zone={zone} />
    </div>
  );
}

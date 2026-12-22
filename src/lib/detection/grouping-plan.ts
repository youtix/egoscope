// What grouping decides for each fact of a result before it stores anything (detection.md
// section 2.2): the event it designates, its coverage wait or group, or a new event; and
// whether one that would create an event matches a withdrawal fingerprint (CL-DET-21).
import 'server-only';

import { getEvent } from '@/lib/events';

import { matchesFingerprint } from './grouping-checks';
import { coverageGroup, waitingFacts } from './grouping-coverage';

import type { CoverageGroup } from './grouping-coverage';
import type { Fact, ModelFact, ResultSource, Settings } from './grouping-create';
import type { Transaction } from '@/lib/db';
import type { DetectedEvent, PlayerEvent } from '@/lib/events';

/**
 * What the owner chose for his own fact (DET-13, DET-28, DET-49, DET-58): a new event, the
 * historical match declined or none found; the attachment to an event he confirmed; or the
 * historical event he confirmed it duplicates.
 */
export type OwnerChoice =
  | Readonly<{ kind: 'new_event' }>
  | Readonly<{ kind: 'attach'; eventId: number }>
  | Readonly<{ kind: 'already_reported'; historicalEventId: number }>;

/**
 * A part's new result, which the caller has just written in its transaction, without the
 * facts that grouping stores: the model's validated-type facts, or the owner's one fact.
 */
export type GroupingRequest =
  | Readonly<{ origin: 'model'; resultId: number; facts: readonly ModelFact[] }>
  | Readonly<{ origin: 'user'; resultId: number; eventTypeId: string; choice: OwnerChoice }>;

/** What becomes of one fact, decided before anything is stored. */
export type Plan =
  | Readonly<{ kind: 'designated'; event: DetectedEvent }>
  | Readonly<{ kind: 'reported'; historicalEventId: number }>
  | Readonly<{ kind: 'wait' }>
  | Readonly<{ kind: 'create'; group: CoverageGroup<ResultSource> | null }>;

/** A fact with what becomes of it. */
export type Planned = Readonly<{ fact: Fact; plan: Plan }>;

/** What one planning reads: the result's part and article, and the settings. */
type Planning = Readonly<{ source: ResultSource; settings: Settings }>;

// An owner's fact holds his type alone (CL-DET-07).
const OWNER_COLUMNS = {
  detectionConfidence: null,
  description: null,
  novelty: null,
  designatedEventId: null,
  timingHintOn: null,
  injuryReturn: null,
  gameStakes: null,
  justification: null,
} as const;

/** The facts of the request, each with what it designates. */
function factsOf(request: GroupingRequest): readonly Fact[] {
  if (request.origin === 'model') {
    return request.facts.map((columns) => ({
      origin: 'model',
      columns,
      target: columns.designatedEventId,
      reportedAs: null,
    }));
  }
  const { choice } = request;
  const fact: Fact = {
    origin: 'user',
    columns: { ...OWNER_COLUMNS, eventTypeId: request.eventTypeId },
    target: choice.kind === 'attach' ? choice.eventId : null,
    reportedAs: choice.kind === 'already_reported' ? choice.historicalEventId : null,
  };
  return [fact];
}

/**
 * The fact with the event it designates, read once; an event deleted since the answer is
 * designated no more, as its foreign key would have it (on delete set null).
 */
async function withTarget(
  tx: Transaction,
  fact: Fact,
): Promise<Readonly<{ fact: Fact; target: PlayerEvent | null }>> {
  const target = fact.target === null ? null : await getEvent(tx, fact.target);
  if (target !== null || fact.target === null) {
    return { fact, target };
  }
  const columns = { ...fact.columns, designatedEventId: null };
  return { fact: { ...fact, columns, target: null }, target: null };
}

/**
 * What the event that the fact designates makes of it (DET-28, DET-44, DET-58): the owner's
 * confirmed match is already reported; a designated event of the player takes the article
 * when it is detected, dismissed included, and makes the fact already reported when it is
 * historical; a gone, calendar-derived or another player's one is no target, so null.
 */
function targetPlan(
  source: ResultSource,
  { fact, target }: Readonly<{ fact: Fact; target: PlayerEvent | null }>,
): Plan | null {
  if (fact.reportedAs !== null) {
    return { kind: 'reported', historicalEventId: fact.reportedAs };
  }
  if (target?.playerId !== source.playerId) {
    return null;
  }
  if (target.origin === 'detected') {
    return { kind: 'designated', event: target };
  }
  return target.origin === 'historical'
    ? { kind: 'reported', historicalEventId: target.playerEventId }
    : null;
}

/**
 * Whether a model's fact of a type with a coverage threshold waits or brings its group to
 * it (CL-DET-27), leaving out the waiting facts that an earlier fact of the request took;
 * any other fact creates its event alone.
 */
async function coveragePlan(
  tx: Transaction,
  { source, settings }: Planning,
  { fact, taken }: Readonly<{ fact: Fact; taken: ReadonlySet<number> }>,
): Promise<Plan> {
  const { eventTypeId } = fact.columns;
  const threshold = settings.thresholds.get(eventTypeId);
  if (threshold === undefined || fact.origin === 'user') {
    return { kind: 'create', group: null };
  }
  const waiting = await waitingFacts(tx, {
    playerId: source.playerId,
    eventTypeId,
    around: source.at,
    days: threshold.days,
  });
  const free = waiting.filter(({ factId }) => !taken.has(factId));
  const group = coverageGroup(free, source, threshold);
  return group === null ? { kind: 'wait' } : { kind: 'create', group };
}

/** Decides, in the request's order, what becomes of each of its facts (detection.md section 2.2). */
export async function planFacts(
  tx: Transaction,
  planning: Planning,
  request: GroupingRequest,
): Promise<readonly Planned[]> {
  const taken = new Set<number>();
  const planned: Planned[] = [];
  for (const given of factsOf(request)) {
    const targeted = await withTarget(tx, given);
    const { fact } = targeted;
    const plan =
      targetPlan(planning.source, targeted) ?? (await coveragePlan(tx, planning, { fact, taken }));
    const members = plan.kind === 'create' ? (plan.group?.members ?? []) : [];
    for (const { factId } of members) {
      taken.add(factId);
    }
    planned.push({ fact, plan });
  }
  return planned;
}

/**
 * Whether a model's fact that would create an event matches a live withdrawal fingerprint
 * at its would-be reference instant (CL-DET-21), and the groups that match; the owner's
 * facts are never checked (CL-DET-07).
 */
export async function withdrawnMatch(
  tx: Transaction,
  source: ResultSource,
  planned: readonly Planned[],
): Promise<Readonly<{ matches: boolean; groups: readonly CoverageGroup<ResultSource>[] }>> {
  const creating = planned.flatMap(({ fact, plan }) =>
    plan.kind === 'create' && fact.origin === 'model' ? { fact, group: plan.group } : [],
  );
  const subjects = creating.map(({ fact, group }) => ({
    playerId: source.playerId,
    eventTypeId: fact.columns.eventTypeId,
    reference: (group?.reference ?? source).at,
  }));
  const matched = await matchesFingerprint(tx, subjects);
  const groups = creating.flatMap(({ group }, index) =>
    group !== null && matched[index] === true ? group : [],
  );
  return { matches: matched.includes(true), groups };
}

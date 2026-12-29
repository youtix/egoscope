// The events of a preview (IMP-19, IMP-22, IMP-25 to IMP-28, IMP-37): the outcome of each
// event once its checks, its correspondences, its withdrawal flag and the owner's answers
// are known; the precedence of each event to add when already computable (IMP-18,
// CL-IMP-17); the tally; and the distribution of the events to add by type and season
// (CL-STA-28, CL-IMP-36), which `preview-distribution.ts` builds. The sources that join
// saved events are those of `joined-sources.ts` (IMP-26).
import 'server-only';

import { eventsOfPlayer } from '@/lib/events';
import { gameLog, seasonSpans } from '@/lib/games';
import { getParam } from '@/lib/params';
import { classifyPrecedence } from '@/lib/stats-engine';
import { endOfDayPacific, toEpochMs, toIsoDate } from '@/lib/time';

import { findDuplicates } from './duplicates';
import { joinedSources } from './joined-sources';
import { distributionOf, seasonOf } from './preview-distribution';

import type { ReplacementScope, ResultEvent, ResultMatch } from './duplicates';
import type { EventSeason, TypeDistribution } from './preview-distribution';
import type { ImportPossibleDuplicateRow } from './types';
import type {
  AcceptedEvent,
  EventCheck,
  ExchangeDate,
  ImportIgnoreReason,
  ImportRefusal,
  ImportWarning,
} from '@/lib/ai-exchange';
import type { Database } from '@/lib/db';
import type { Precedence, PrecedenceGame, RetainedPeriod } from '@/lib/stats-engine';
import type { EpochMs } from '@/lib/time';

/** The owner's answer on a possible duplicate, or a duplicate kept as distinct (IMP-25, IMP-26). */
export type PossibleDuplicateAnswer = ImportPossibleDuplicateRow['answer'];

/** The owner's answer for the event at a 1-based position on the saved event `playerEventId` (IMP-25, IMP-26). */
export type EventAnswer = Readonly<{
  position: number;
  playerEventId: number;
  answer: PossibleDuplicateAnswer;
}>;

/** A possible duplicate of an event to add, with the owner's answer, null while it awaits one (IMP-25). */
export type PossibleDuplicate = Readonly<{
  playerEventId: number;
  answer: PossibleDuplicateAnswer | null;
}>;

/**
 * The outcome of an event in the preview (IMP-19): ignored, refused, awaiting the owner's
 * split choice, a duplicate of a saved event or of an earlier event of the result, not
 * recorded as sensitive data at the owner's word (IMP-37), or to add, with the type it
 * would be recorded under, the saved event it was kept distinct from, its possible
 * duplicates, its withdrawal flag (CL-IMP-28), its precedence and its season.
 */
export type PreviewEvent = Readonly<{ position: number }> &
  (
    | Readonly<{ outcome: 'ignored'; reason: ImportIgnoreReason }>
    | Readonly<{
        outcome: 'refused';
        refusals: readonly ImportRefusal[];
        warnings: readonly ImportWarning[];
      }>
    | Readonly<{
        outcome: 'awaiting_split_choice';
        event: AcceptedEvent;
        warnings: readonly ImportWarning[];
      }>
    | Readonly<{
        outcome: 'duplicate_not_added';
        of: Readonly<{ playerEventId: number }> | Readonly<{ position: number }>;
        event: AcceptedEvent;
        warnings: readonly ImportWarning[];
      }>
    | Readonly<{ outcome: 'not_recorded_sensitive_data'; event: AcceptedEvent }>
    | Readonly<{
        outcome: 'added' | 'added_with_warning';
        eventTypeId: string;
        event: AcceptedEvent;
        warnings: readonly ImportWarning[];
        keptDistinctFrom: number | null;
        possibleDuplicates: readonly PossibleDuplicate[];
        flagged: boolean;
        precedence: Precedence;
        season: EventSeason;
      }>
  );

/** An event to add of the preview. */
export type EventToAdd = Extract<PreviewEvent, Readonly<{ eventTypeId: string }>>;

/**
 * The tally of the preview (IMP-22, CA-IMP-11): the events to add, those with a warning
 * among them, the flagged ones among them; the duplicates, the ignored and the refused
 * events; the sources of the result that the save attaches to saved historical events
 * (IMP-26, CL-IMP-16); those awaiting a split choice, those not recorded as sensitive
 * data; and the events to add whose possible duplicates still await an answer, on which
 * saving waits.
 */
export type PreviewTally = Readonly<{
  added: number;
  addedWithWarning: number;
  flagged: number;
  duplicates: number;
  sourcesAttached: number;
  ignored: number;
  refused: number;
  awaitingSplitChoice: number;
  notRecorded: number;
  awaitingAnswers: number;
}>;

/**
 * What the events of a preview are judged with: the player, the checks, the retained
 * coverage that the distribution lists, the owner's answers and declines, and a
 * replacement's scope.
 */
export type EventsInput = Readonly<{
  playerId: string;
  checks: readonly EventCheck[];
  retainedPeriods: readonly RetainedPeriod[];
  answers: readonly EventAnswer[];
  /** The positions of the events to add that the owner does not record, as sensitive data (IMP-37). */
  declined: readonly number[];
  replacement: ReplacementScope | null;
}>;

/** The events of a preview, its tally and its distribution. */
export type PreviewEvents = Readonly<{
  events: readonly PreviewEvent[];
  tally: PreviewTally;
  distribution: readonly TypeDistribution[];
}>;

type Accepted = Extract<EventCheck, Readonly<{ event: AcceptedEvent }>>;

/** The first instant that tells whether a source precedes the event's game: its reference instant (CL-SEN-02). */
function referenceInstantOf(date: ExchangeDate): EpochMs {
  return date.kind === 'instant' ? toEpochMs(date.at) : endOfDayPacific(toIsoDate(date.on));
}

/**
 * The precedence of an event to add when already computable (IMP-18, CL-IMP-17): against
 * the first game of his teams after its reference instant, played or not, `to_verify`
 * until a source precedes that game.
 */
function precedenceOf(event: AcceptedEvent, games: readonly PrecedenceGame[]): Precedence {
  const after = referenceInstantOf(event.publicDate);
  const firstTeamGame = games.find(({ scheduledStartAt }) => scheduledStartAt > after) ?? null;
  const sources = event.sources.map(({ publicationDate }) => ({
    publicationDateOn: toIsoDate(publicationDate.on),
    publicationAt: publicationDate.kind === 'instant' ? toEpochMs(publicationDate.at) : null,
  }));
  return classifyPrecedence(sources, { measuredGame: null, firstTeamGame });
}

/**
 * His team games after the earliest reference instant of the events to add, one read for
 * them all (CL-IMP-17); none without an event to add.
 */
async function teamGamesOf(
  db: Database,
  playerId: string,
  events: readonly AcceptedEvent[],
): Promise<readonly PrecedenceGame[]> {
  const instants = events.map(({ publicDate }) => referenceInstantOf(publicDate));
  if (instants.length === 0) {
    return [];
  }
  const games = await gameLog(db, playerId, toEpochMs(Math.min(...instants)));
  return games.map(({ game }) => ({
    scheduledStartAt: game.scheduledStartAt,
    gameDayOn: game.gameDayOn,
  }));
}

/** The type that an accepted event would be recorded under, null while its split choice awaits (IMP-11). */
function typeIdOf(event: AcceptedEvent): string | null {
  return event.type.kind === 'type' ? event.type.typeId : null;
}

/** The answer of the owner for the event at `position` on the saved event `playerEventId`, if any. */
function answerOf(
  answers: readonly EventAnswer[],
  position: number,
  playerEventId: number,
): PossibleDuplicateAnswer | null {
  const given = answers.find(
    (answer) => answer.position === position && answer.playerEventId === playerEventId,
  );
  return given?.answer ?? null;
}

/** The element at `index` of a list that holds one there: one answer per result event, one position per accepted event. */
function at<T>(list: readonly T[], index: number): T {
  const element = list[index];
  if (element === undefined) {
    throw new Error(`No element at ${String(index)}: the lists of a preview go in step.`);
  }
  return element;
}

/**
 * The outcome of an accepted event from its correspondence (IMP-25, IMP-26, IMP-37): a
 * duplicate, awaiting its split choice, or to add, unless the owner answered that one of
 * its possible duplicates is the same fact, which makes it that event's duplicate, or
 * declined it as sensitive data. The precedence and the season come later.
 */
function settle(
  check: Accepted,
  match: ResultMatch,
  { positions, input }: Readonly<{ positions: readonly number[]; input: EventsInput }>,
): PreviewEvent | Omit<EventToAdd, 'precedence' | 'season'> {
  const { position, event, warnings } = check;
  const eventTypeId = typeIdOf(event);
  if (eventTypeId === null || match.kind === 'awaiting_type') {
    return { position, outcome: 'awaiting_split_choice', event, warnings };
  }
  if (match.kind !== 'added') {
    const of =
      match.kind === 'saved_duplicate'
        ? { playerEventId: match.playerEventId }
        : { position: at(positions, match.index) };
    return { position, outcome: 'duplicate_not_added', of, event, warnings };
  }
  const possibleDuplicates = match.possibleDuplicates.map((playerEventId) => ({
    playerEventId,
    answer: answerOf(input.answers, position, playerEventId),
  }));
  const same = possibleDuplicates.find(({ answer }) => answer === 'same_fact');
  if (same !== undefined) {
    const of = { playerEventId: same.playerEventId };
    return { position, outcome: 'duplicate_not_added', of, event, warnings };
  }
  if (input.declined.includes(position)) {
    return { position, outcome: 'not_recorded_sensitive_data', event };
  }
  return {
    position,
    outcome: check.outcome,
    eventTypeId,
    event,
    warnings,
    keptDistinctFrom: match.keptDistinctFrom,
    possibleDuplicates,
    flagged: match.flagged,
  };
}

function count(
  events: readonly PreviewEvent[],
  ...outcomes: readonly PreviewEvent['outcome'][]
): number {
  return events.filter(({ outcome }) => outcomes.includes(outcome)).length;
}

/**
 * How many sources of the result join his saved historical events (IMP-22, IMP-26,
 * CL-IMP-16), as the save attaches them: those of `joinedSources`, for the saved events
 * and the maximum `backtests.maxSourcesPerEvent`, each read once.
 */
async function countAttached(
  db: Database,
  playerId: string,
  events: readonly PreviewEvent[],
): Promise<number> {
  const savedEvents = await eventsOfPlayer(db, playerId);
  const maxSources = await getParam(db, 'backtests.maxSourcesPerEvent');
  const duplicates = events.filter((event) => event.outcome === 'duplicate_not_added');
  return joinedSources(savedEvents, duplicates, maxSources).flatMap(({ sources }) => sources)
    .length;
}

function tallyOf(
  events: readonly PreviewEvent[],
  toAdd: readonly EventToAdd[],
  sourcesAttached: number,
): PreviewTally {
  return {
    added: toAdd.length,
    addedWithWarning: count(events, 'added_with_warning'),
    flagged: toAdd.filter(({ flagged }) => flagged).length,
    duplicates: count(events, 'duplicate_not_added'),
    sourcesAttached,
    ignored: count(events, 'ignored'),
    refused: count(events, 'refused'),
    awaitingSplitChoice: count(events, 'awaiting_split_choice'),
    notRecorded: count(events, 'not_recorded_sensitive_data'),
    awaitingAnswers: toAdd.filter(({ possibleDuplicates }) =>
      possibleDuplicates.some(({ answer }) => answer === null),
    ).length,
  };
}

/**
 * The events of a preview (IMP-18, IMP-19, IMP-22, IMP-25 to IMP-28, IMP-37, CL-IMP-13,
 * CL-IMP-17, CL-IMP-28, CL-IMP-36, CA-IMP-11): each accepted event, in the order of the
 * result, is compared with the earlier ones and with his saved historical events, those
 * of a replacement's scope left out, the owner's "Distinct events" turning the duplicate
 * of a saved event into an event to add; a possible duplicate that the owner says is the
 * same fact makes the event its duplicate, and an event he declines as sensitive data is
 * not recorded. Each event to add gets its withdrawal flag, its precedence against the
 * first game of his teams after its reference instant, and its season, known or to
 * confirm; the tally counts each outcome and the sources that join his saved events
 * (IMP-26, CL-IMP-16), and the distribution gives, per type of the
 * retained coverage and per other type of the events to add, their count by season, every
 * stored season of the type's retained period included. Nothing is written.
 */
export async function previewEvents(db: Database, input: EventsInput): Promise<PreviewEvents> {
  const accepted = input.checks.filter((check): check is Accepted => 'event' in check);
  const positions = accepted.map(({ position }) => position);
  const results: readonly ResultEvent[] = accepted.map(({ event }) => ({
    event,
    eventTypeId: typeIdOf(event),
  }));
  const keptAsDistinct = new Set(
    input.answers
      .filter(({ answer }) => answer === 'keep_as_distinct')
      .map(({ position }) => positions.indexOf(position)),
  );
  const matches = await findDuplicates(db, {
    playerId: input.playerId,
    results,
    keptAsDistinct,
    replacement: input.replacement,
  });
  const settled = input.checks.map((check) =>
    'event' in check
      ? settle(check, at(matches, positions.indexOf(check.position)), { positions, input })
      : check,
  );
  const pending = settled.filter((event) => 'eventTypeId' in event);
  const games = await teamGamesOf(
    db,
    input.playerId,
    pending.map(({ event }) => event),
  );
  const spans = await seasonSpans(db);
  const events = settled.map((event): PreviewEvent => {
    if (!('eventTypeId' in event)) {
      return event;
    }
    return {
      ...event,
      precedence: precedenceOf(event.event, games),
      season: seasonOf(event.event.publicDate, spans),
    };
  });
  const toAdd = events.filter((event): event is EventToAdd => 'eventTypeId' in event);
  return {
    events,
    tally: tallyOf(events, toAdd, await countAttached(db, input.playerId, events)),
    distribution: distributionOf(toAdd, input.retainedPeriods, spans),
  };
}

// The events of a checked research result, written in the transaction of its save (IMP-14,
// IMP-17, IMP-19, IMP-23, IMP-26 to IMP-28, IMP-37): the events to add, the sources that
// join his saved events, the spot-check verdicts and what the withdrawal ledger keeps of the
// owner's decisions. Nothing here judges an event again: the preview that he confirmed says
// what each one becomes. Internal to the module, out of its barrel.
import 'server-only';

import {
  addSources,
  createHistorical,
  eraseMatchingFingerprints,
  eventsOfPlayer,
  incrementWithdrawnEventCount,
  markTypeLink,
  recordSpotCheck,
} from '@/lib/events';
import { getParam } from '@/lib/params';
import { toEpochMs, toIsoDate } from '@/lib/time';

import { joinedSources, sourcesThatJoin } from './joined-sources';
import { newEventOf, newSourceOf } from './save-event-rows';

import type { Preview } from './preview-content';
import type { EventToAdd, PreviewEvent, PreviewTally } from './preview-events';
import type { SharedWith } from './save-event-rows';
import type { CheckedSource, ResearchResult } from '@/lib/ai-exchange';
import type { Transaction } from '@/lib/db';
import type { CreatedHistorical } from '@/lib/events';

/** A checked result to record under the import `importId`: its preview, the result read and the types the request asked. */
type EventsToRecord = Readonly<{
  importId: number;
  computed: Readonly<{
    preview: Preview;
    result: ResearchResult;
    requestedIds: readonly string[];
  }>;
}>;

/**
 * What was recorded: the event that each event of the result became, or is the duplicate
 * of, by its position there; and how many source rows were written, those that join a
 * saved event included.
 */
type RecordedEvents = Readonly<{
  recorded: ReadonlyMap<number, number>;
  sourcesWritten: number;
}>;

type Duplicate = Extract<PreviewEvent, Readonly<{ outcome: 'duplicate_not_added' }>>;

/** An event to add with the sources that it is recorded with. */
type Addition = Readonly<{ toAdd: EventToAdd; sources: readonly CheckedSource[] }>;

/** An event to add once it is recorded, with the identifiers of its sources, in their order. */
type RecordedAddition = Addition & CreatedHistorical;

/** The event that a position of the result leads to: a saved one, or one to add by its index among them. */
type Destination = SharedWith;

/** Refuses, as a bug of the caller, a preview that still waits for the owner (IMP-11, IMP-25). */
function requireDecided({ awaitingSplitChoice, awaitingAnswers }: PreviewTally): void {
  if (awaitingSplitChoice > 0 || awaitingAnswers > 0) {
    throw new Error('A result is saved only once the owner has answered for all its events.');
  }
}

/**
 * Where each event of the result leads, by its position (IMP-26, CL-IMP-13, CL-IMP-38): an
 * event to add to itself, a duplicate to its saved event or where the first event of its
 * chain leads, which is never the duplicate of another event of the result. A declined
 * event leads nowhere, nor does its duplicate, since nothing may designate the fact that
 * the owner declined (IMP-37).
 */
function destinationsOf(
  toAdd: readonly EventToAdd[],
  duplicates: readonly Duplicate[],
): ReadonlyMap<number, Destination> {
  const firsts = new Map<number, Destination>([
    ...toAdd.map(({ position }, eventIndex) => [position, { eventIndex }] as const),
    ...duplicates.flatMap(({ position, of }) =>
      'playerEventId' in of ? [[position, of] as const] : [],
    ),
  ]);
  const chained = duplicates.flatMap(({ position, of }) => {
    const first = 'position' in of ? firsts.get(of.position) : undefined;
    return first === undefined ? [] : [[position, first] as const];
  });
  return new Map([...firsts, ...chained]);
}

/** The key of a destination: the same for two positions that lead to one event. */
function keyOf(destination: Destination): string {
  return 'eventIndex' in destination
    ? `added ${String(destination.eventIndex)}`
    : `saved ${String(destination.playerEventId)}`;
}

/**
 * The event that each shared link of `toAdd`, the event to add at `eventIndex`, names, by
 * the position it warns of (IMP-17, IMP-37): another event that is recorded, once when two
 * positions lead to it; a position that leads nowhere or to `toAdd` itself is left out.
 */
function sharedWithOf(
  toAdd: EventToAdd,
  eventIndex: number,
  destinations: ReadonlyMap<number, Destination>,
): ReadonlyMap<number, Destination> {
  const named = new Set([keyOf({ eventIndex })]);
  const others = new Map<number, Destination>();
  const shared = toAdd.warnings.filter((warning) => warning.kind === 'shared_link');
  for (const { otherPosition } of shared) {
    const other = destinations.get(otherPosition);
    if (other === undefined || named.has(keyOf(other))) {
      continue;
    }
    named.add(keyOf(other));
    others.set(otherPosition, other);
  }
  return others;
}

/**
 * The events to add, each with the oldest of its own sources and those of its duplicates in
 * the result (IMP-14, IMP-26, CL-IMP-16).
 */
function additionsOf(
  toAdd: readonly EventToAdd[],
  duplicates: readonly Duplicate[],
  maxSources: number,
): readonly Addition[] {
  const byFirst = Map.groupBy(duplicates, ({ of }) => ('position' in of ? of.position : null));
  return toAdd.map((event) => {
    const chain = [event, ...(byFirst.get(event.position) ?? [])];
    const candidates = chain.flatMap(({ event: { sources } }) => sources);
    return { toAdd: event, sources: sourcesThatJoin([], candidates, maxSources) };
  });
}

/**
 * Creates the events to add in one batch (IMP-14, IMP-19) and marks the ones that a merge
 * leaves to requalify (TAX-25, CL-IMP-21). The checks judged every text, so a refused one
 * is a bug.
 */
async function createAdded(
  tx: Transaction,
  { importId, computed: { preview, result, requestedIds } }: EventsToRecord,
  {
    additions,
    destinations,
  }: Readonly<{
    additions: readonly Addition[];
    destinations: ReadonlyMap<number, Destination>;
  }>,
): Promise<readonly RecordedAddition[]> {
  const created = await createHistorical(tx, {
    importId,
    events: additions.map(({ toAdd, sources }, eventIndex) =>
      newEventOf(toAdd, {
        playerId: preview.request.player.id,
        typeAsRead: result.events[toAdd.position - 1]?.eventType,
        requestedIds,
        sources,
        sharedWith: sharedWithOf(toAdd, eventIndex, destinations),
      }),
    ),
  });
  if (!created.ok) {
    throw new Error(`A checked event was refused at its save: ${JSON.stringify(created.error)}`);
  }
  const recorded = additions.flatMap((addition, index) => {
    const row = created.value[index];
    return row === undefined ? [] : { ...addition, ...row };
  });
  const toRequalify = recorded.filter(
    ({ toAdd: { event } }) => event.type.kind === 'type' && event.type.toRequalify,
  );
  if (toRequalify.length > 0) {
    await markTypeLink(
      tx,
      toRequalify.map(({ playerEventId }) => playerEventId),
      'to_requalify',
    );
  }
  return recorded;
}

/**
 * Attaches to his saved events the new sources of their duplicates in the result, as
 * `joinedSources` gives them, and gives how many joined (IMP-26, IMP-28, CA-IMP-13,
 * CL-IMP-16). Without a duplicate, nothing is read.
 */
async function joinSources(
  tx: Transaction,
  { importId, computed: { preview } }: EventsToRecord,
  { duplicates, maxSources }: Readonly<{ duplicates: readonly Duplicate[]; maxSources: number }>,
): Promise<number> {
  if (duplicates.length === 0) {
    return 0;
  }
  const savedEvents = await eventsOfPlayer(tx, preview.request.player.id);
  let joined = 0;
  for (const { playerEventId, sources } of joinedSources(savedEvents, duplicates, maxSources)) {
    const added = await addSources(tx, {
      playerEventId,
      importId,
      sources: sources.map((source) => newSourceOf(source)),
    });
    joined += added.length;
  }
  return joined;
}

/**
 * Records the owner's verdicts of the spot check (IMP-23), each on the row of the source
 * that its event cites at that position, found by its cleaned link, since a duplicate's
 * sources have positions of their own; a source cut from its event has no row, and its
 * verdict is recorded nowhere.
 */
async function recordVerdicts(
  tx: Transaction,
  verdicts: Preview['spotCheck']['verdicts'],
  recorded: readonly RecordedAddition[],
): Promise<void> {
  for (const { position, sourcePosition, verdict } of verdicts) {
    const event = recorded.find(({ toAdd }) => toAdd.position === position);
    const cited = event?.toAdd.event.sources.find((source) => source.position === sourcePosition);
    const index = event?.sources.findIndex(({ cleanedUrl }) => cleanedUrl === cited?.cleanedUrl);
    const sourceId = event?.sourceIds[index ?? -1];
    if (sourceId !== undefined) {
      await recordSpotCheck(tx, sourceId, verdict);
    }
  }
}

/**
 * Settles the withdrawal ledger (IMP-37, CL-DSN-04, CL-DSN-06, CL-IMP-28): the counter
 * grows by the events that the owner declined as sensitive data, and each flagged event that
 * is recorded erases the fingerprints it matches, under its type and by its instant, or its
 * date as written.
 */
async function settleLedger(
  tx: Transaction,
  { request, tally }: Preview,
  toAdd: readonly EventToAdd[],
): Promise<void> {
  if (tally.notRecorded > 0) {
    await incrementWithdrawnEventCount(tx, tally.notRecorded);
  }
  const flaggedEvents = toAdd.filter(({ flagged }) => flagged);
  for (const { eventTypeId, event } of flaggedEvents) {
    const date = event.publicDate;
    await eraseMatchingFingerprints(tx, {
      playerId: request.player.id,
      eventTypeId,
      reference: date.kind === 'date' ? toIsoDate(date.on) : toEpochMs(date.at),
    });
  }
}

/**
 * Records the events of a checked research result as its preview says, in the caller's
 * transaction (IMP-14, IMP-17, IMP-19, IMP-23, IMP-26 to IMP-28, IMP-30, IMP-37, TAX-25,
 * CA-IMP-13, CL-DSN-04, CL-DSN-06, CL-IMP-02, CL-IMP-09, CL-IMP-16, CL-IMP-21, CL-IMP-28).
 * Each event to add is created with its sheet, its warnings and the oldest sources of its
 * own and its duplicates' within `backtests.maxSourcesPerEvent`; the new sources of the
 * duplicates of a saved historical event join it, no saved source leaving; the owner's
 * verdicts go on the sources recorded. An event declined as sensitive data leaves nothing,
 * its duplicates included, but one more withdrawn event in the counter, and a flagged event
 * that is recorded erases the fingerprints it matches. A preview that still waits for a
 * split choice or an answer is a bug of the caller, and throws before anything is written.
 */
export async function recordEvents(
  tx: Transaction,
  input: EventsToRecord,
): Promise<RecordedEvents> {
  const { preview } = input.computed;
  requireDecided(preview.tally);
  const toAdd = preview.events.filter((event) => 'eventTypeId' in event);
  const duplicates = preview.events.filter((event) => event.outcome === 'duplicate_not_added');
  const maxSources = await getParam(tx, 'backtests.maxSourcesPerEvent');
  const destinations = destinationsOf(toAdd, duplicates);
  const additions = additionsOf(toAdd, duplicates, maxSources);
  const recorded = await createAdded(tx, input, { additions, destinations });
  const joined = await joinSources(tx, input, { duplicates, maxSources });
  await recordVerdicts(tx, preview.spotCheck.verdicts, recorded);
  await settleLedger(tx, preview, toAdd);
  const eventIds = new Map(
    [...destinations].flatMap(([position, to]): [number, number][] => {
      const id = 'playerEventId' in to ? to.playerEventId : recorded[to.eventIndex]?.playerEventId;
      return id === undefined ? [] : [[position, id]];
    }),
  );
  const created = recorded.flatMap(({ sourceIds }) => sourceIds).length;
  return { recorded: eventIds, sourcesWritten: created + joined };
}

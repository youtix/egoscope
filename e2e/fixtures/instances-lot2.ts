/**
 * The schemas of the answers of the Lot 2 per-caller scenarios of src/lib/testing/instances/,
 * by name. A task that adds a Lot 2 scenario adds its schema to `LOT2_INSTANCE_SCHEMAS`, in
 * name order, with a piece that only it uses just above the object; a piece that several
 * schemas of this file use goes there too, once. A schema that needs a piece of instances.ts
 * writes it again here, as the entries already do for a player or a type, rather than
 * importing or moving it.
 *
 * A scenario is one of Lot 2 when it writes rows of a Lot 2 table, or when only journeys of
 * e2e/lot2/ seed it. A Lot 2 table is one of a Lot 2 file of
 * docs/engineering/domain-model/, or one that the index of its README gives lot 2.
 *
 * instances.ts imports this file, and this file never imports instances.ts. As there,
 * nothing here loads a file of src/.
 */
import { z } from 'zod';

// A player that a scenario answers: their identifier and their invented name. Schemas of
// instances.ts use it too: it is here because the import goes that way only.
export const NAMED_PLAYER = z.strictObject({ id: z.uuid(), name: z.string() });
// The parts that the answer of `own-detection-request` repeats: a paused player, a request
// with its reference and a detected event with its description.
const PAUSED_PLAYER = NAMED_PLAYER.extend({ status: z.literal('paused') });
const REQUEST = z.strictObject({ id: z.int(), reference: z.string() });
const EVENT = z.strictObject({ id: z.int(), description: z.string() });
// An occurrence that the answer of `own-type-occurrences` repeats.
const OCCURRENCE = z.strictObject({
  outlet: z.string(),
  title: z.string(),
  justification: z.string(),
});

/** What each Lot 2 per-caller scenario answers, by name: one schema per scenario. */
export const LOT2_INSTANCE_SCHEMAS = {
  'own-article-fate': z.strictObject({
    article: z.strictObject({
      id: z.int(),
      title: z.string(),
      outlet: z.string(),
      link: z.string(),
    }),
    players: z.strictObject({ recognized: NAMED_PLAYER, added: NAMED_PLAYER }),
    event: z.strictObject({ id: z.int() }),
    models: z.strictObject({ first: z.string(), second: z.string() }),
  }),
  'own-detection-journal': z.strictObject({
    day: z.iso.date(),
    counters: z.strictObject({
      articlesReceived: z.int(),
      articlesNotPrefilteredIn: z.int(),
      articlesClassified: z.int(),
      articlesClassifiedWithoutFact: z.int(),
      articlesFailed: z.int(),
      articlesStillQueued: z.int(),
      factsAttachedToExistingEvent: z.int(),
      factsBelowThreshold: z.int(),
      factsBelowCoverageThreshold: z.int(),
      factsOld: z.int(),
      factsAlreadyReportedByBacktest: z.int(),
      proposalsSubmitted: z.int(),
      occurrencesAdded: z.int(),
      descriptionsReplaced: z.int(),
      eventsCreated: z.int(),
      quotaCallsUsed: z.int(),
      quotaCallsLeft: z.int(),
    }),
    modelId: z.string(),
  }),
  'own-detection-request': z.strictObject({
    eventType: z.strictObject({ id: z.string(), name: z.string() }),
    urgent: z.strictObject({
      player: PAUSED_PLAYER,
      request: REQUEST,
      playedEvent: EVENT,
      upcomingEvent: EVENT,
    }),
    settled: z.strictObject({ player: PAUSED_PLAYER, request: REQUEST, playedEvent: EVENT }),
  }),
  'own-lot2-event-everywhere': z.strictObject({
    player: z.strictObject({ id: z.uuid(), name: z.string(), status: z.literal('paused') }),
    otherPlayer: z.strictObject({ id: z.uuid(), name: z.string(), status: z.literal('paused') }),
    event: z.strictObject({ id: z.int(), description: z.string() }),
    otherEvent: z.strictObject({ id: z.int(), description: z.string() }),
    firstArticle: z.strictObject({ id: z.int(), title: z.string() }),
    sharedArticle: z.strictObject({ id: z.int(), title: z.string() }),
    alertSheet: z.strictObject({ id: z.int() }),
    trackedCase: z.strictObject({ id: z.int(), caseId: z.int() }),
    oldMessage: z.strictObject({ id: z.int(), telegramMessageId: z.int() }),
    recentMessage: z.strictObject({ id: z.int(), telegramMessageId: z.int() }),
  }),
  'own-player-detected-block': z.strictObject({
    player: z.strictObject({ id: z.uuid(), name: z.string(), status: z.literal('paused') }),
    eventType: z.strictObject({ id: z.string(), name: z.string() }),
    exposure: z.strictObject({ articleCount: z.int(), windowDays: z.int() }),
    modelEvent: z.strictObject({ id: z.int(), confidence: z.int() }),
    dismissedEvent: z.strictObject({ id: z.int(), confidence: z.int() }),
    ownEvent: z.strictObject({ id: z.int() }),
  }),
  'own-type-occurrences': z.strictObject({
    player: z.strictObject({ id: z.uuid(), name: z.string(), status: z.literal('paused') }),
    first: z.strictObject({
      id: z.string(),
      name: z.string(),
      originating: OCCURRENCE,
      ordinary: OCCURRENCE,
    }),
    second: z.strictObject({ id: z.string(), name: z.string(), originating: OCCURRENCE }),
  }),
};

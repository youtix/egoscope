import { eq } from 'drizzle-orm';
import { describe, expect, it, onTestFinished } from 'vitest';
import { z } from 'zod';

import {
  backtestRequestEvents,
  calendarDerivationRequests,
  caseHistoryEntries,
  caseManualDecisions,
  caseReviewFlags,
  cases,
  caseTriggeredCriteria,
  createTestDatabase,
  eventCorrections,
  eventImportWarnings,
  followedPlayers,
  importEventOutcomes,
  importPossibleDuplicates,
  mappingCandidates,
  outboxFacts,
  playerDirectoryEntries,
  playerDirectoryTeams,
  playerIndicators,
  playerNameVariants,
  profileValueVersions,
  recalculationJobs,
  restoreReportEvents,
  restoreReports,
  statCorrections,
  statsSourceMappings,
  tallyExits,
  teams,
  typeOccurrences,
  verdictHistoryEntries,
} from '@/lib/db';
import { isDeletedPlayer, withdrawnEventCount } from '@/lib/events';
import { record } from '@/lib/journal';
import { reactivate, withdraw } from '@/lib/players';
import { err, ok } from '@/lib/result';
import {
  applySeed,
  DATABASE_TEST_TIMEOUT_MS,
  insertEventSource,
  insertProfile,
  insertUnmappedPlayer,
  insertWithdrawalFingerprint,
  insertWithdrawnEventCount,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs, toIsoDate } from '@/lib/time';

import { erasePlayerWith } from './erase-player';
import { deletePlayerData, erasePlayer } from './player-data';
import {
  changedBy,
  contentOf,
  foreignKeysOf,
  linesOf,
  rowsBeyond,
  rowsNaming,
  shown,
  tablesOf,
  valuesOf,
} from './player-test-support';
import { eraseEventWithScope } from './withdraw';

import type { PlayerErasureVariant } from './erase-player';
import type { Database, Transaction } from '@/lib/db';

const AT = toEpochMs(Date.UTC(2026, 10, 20, 8));
const INSTANCE = 'own-player-to-delete';
// The keys of the player to erase and of the one who stays.
const ERASED_KEY = '188785e9f1';
const KEPT_KEY = 'd97933a0b4';
const SEASON = '2024-25';
const NOTHING_DELETED = ok({ deletedCount: 0, refused: [], unreachable: [] });
const RESTORE: PlayerErasureVariant = { kind: 'restore_reapplication' };

const withId = z.object({ id: z.number() });
const ownSchema = z.object({
  player: z.object({ id: z.string(), name: z.string() }),
  request: withId,
  imported: withId,
  requestToDo: withId,
  historicalEvent: withId,
  calendarEvent: withId,
  validCase: withId,
});
type Own = z.infer<typeof ownSchema>;

/** A database of the test's own, on the clock AT. */
async function database(): Promise<Database> {
  onTestFinished(installFakeClock(fixedClock(AT)));
  const created = await createTestDatabase();
  onTestFinished(created.close);
  return created.db;
}

/** The two events in two cases, the two requests and the import of the instance `instance`. */
async function seeded(db: Database, instance: string): Promise<Own> {
  const seed = await applySeed(db, { scenarios: [INSTANCE], instance });
  return ownSchema.parse(seed.ok ? seed.value.written[INSTANCE] : seed.error);
}

const variantOf = (instance: string) => `The Tall One ${instance}`;
const sourceRefOf = (instance: string) => `own-player-${instance}`;

/** Gives the player a variant, a candidate, a corrected line, indicators and a directory entry. */
async function enrichIdentity(db: Database, own: Own, instance: string): Promise<void> {
  const playerId = own.player.id;
  const [measured] = await db.select().from(cases).where(eq(cases.id, own.validCase.id));
  const gameId = measured?.measuredGameId ?? 0;
  const text = variantOf(instance);
  await db
    .insert(playerNameVariants)
    .values({ playerId, kind: 'nickname', text, normalizedText: text.toLowerCase() });
  const [mapping] = await db
    .select()
    .from(statsSourceMappings)
    .where(eq(statsSourceMappings.playerId, playerId));
  const identity = { sourcePlayerRef: sourceRefOf(instance), displayName: own.player.name };
  await db.insert(mappingCandidates).values({ mappingId: mapping?.id ?? 0, ...identity });
  await db.insert(statCorrections).values({
    playerId,
    gameId,
    element: 'points',
    oldValue: 20,
    newValue: 21,
    origin: 'correction_window',
  });
  await db.insert(playerIndicators).values({
    playerId,
    indicatorSeason: SEASON,
    gamesPlayedThisSeason: 10,
    lastGamePlayedId: gameId,
    computedAt: new Date(AT),
  });
  const [entry] = await db
    .insert(playerDirectoryEntries)
    .values({
      statsSource: 'sportsdataverse_espn',
      season: SEASON,
      ...identity,
      searchNames: [own.player.name.toLowerCase()],
      fetchedAt: new Date(AT),
    })
    .returning();
  const [team] = await db.select().from(teams).limit(1);
  await db.insert(playerDirectoryTeams).values({
    entryId: entry?.id ?? 0,
    teamId: team?.id ?? 0,
    firstGameOn: '2024-10-22',
    lastGameOn: '2025-04-13',
  });
}

/** Gives the player's valid case each of its children, and a profile with its two histories. */
async function enrichCase(db: Database, own: Own): Promise<void> {
  const caseId = own.validCase.id;
  const [measured] = await db.select().from(cases).where(eq(cases.id, caseId));
  const measuredGameId = measured?.measuredGameId ?? 0;
  const eventTypeId = measured?.eventTypeId ?? '';
  const playerId = own.player.id;
  await db
    .insert(caseTriggeredCriteria)
    .values({ caseId, criterion: 'opponent_strength', triggeringValues: {} });
  await db.insert(caseReviewFlags).values({ caseId, flag: 'ejection', measuredGameId });
  await db.insert(caseManualDecisions).values({
    caseId,
    kind: 'exclude',
    exclusionReason: 'playing_time',
    previousStatus: 'measured',
    measuredGameId,
  });
  await db.insert(caseHistoryEntries).values({ caseId, status: 'measured', cause: 'new_cases' });
  const profile = await insertProfile(db, { playerId, eventTypeId, view: 'historical_only' });
  await db.insert(profileValueVersions).values({
    sensitivityProfileId: profile.id,
    effectiveAt: new Date(AT),
    validCount: 0,
    verdictLevel: 'inconclusive',
    profileConfidence: 'low',
    validCaseThreshold: 5,
  });
  await db.insert(verdictHistoryEntries).values({
    sensitivityProfileId: profile.id,
    oldVerdictLevel: 'inconclusive',
    oldProfileConfidence: 'medium',
    newVerdictLevel: 'inconclusive',
    newProfileConfidence: 'low',
    cause: 'new_cases',
  });
  await db.insert(tallyExits).values({ playerId, eventTypeId, exitReason: 'erased' });
  await db.insert(typeOccurrences).values({
    eventTypeId,
    playerId,
    articleUrl: 'https://news.example.com/occurrence',
    articlePublishedAt: new Date(AT),
    articlePublicationPrecision: 'exact',
  });
}

/** Gives the player's events, imports and requests each of the rows that the instance leaves out. */
async function enrichTraces(db: Database, own: Own): Promise<void> {
  const [playerEventId, otherEventId] = [own.historicalEvent.id, own.calendarEvent.id];
  const importId = own.imported.id;
  await insertEventSource(db, { playerEventId });
  await db
    .insert(eventImportWarnings)
    .values({ playerEventId, importId, kind: 'confidence_defaulted' });
  await db.insert(eventCorrections).values({ playerEventId, field: 'description' });
  await db.insert(importEventOutcomes).values({ importId, outcome: 'added', playerEventId });
  await db.insert(importPossibleDuplicates).values({
    importId,
    resultPlayerEventId: playerEventId,
    existingPlayerEventId: otherEventId,
    answer: 'distinct_facts',
  });
  const backtestRequestId = own.requestToDo.id;
  await db.insert(backtestRequestEvents).values({ backtestRequestId, playerEventId });
  await db.insert(outboxFacts).values({ kind: 'backtest_request_to_do', backtestRequestId });
  await db.insert(calendarDerivationRequests).values({
    kind: 'full',
    playerId: own.player.id,
    cause: 'birthday_changed',
    followsOwnerChange: true,
  });
  const [report] = await db
    .insert(restoreReports)
    .values({
      backupCreatedAt: new Date(AT),
      sourceKind: 'backup',
      tableCounts: {},
      playersDeletedAgain: 0,
      eventsWithdrawnAgain: 0,
      ledgerCarriedOver: true,
      olderThanHorizon: false,
      consistencyCheckPassed: true,
    })
    .returning();
  await db
    .insert(restoreReportEvents)
    .values({ restoreReportId: report?.id ?? 0, playerEventId: otherEventId });
}

/** Records an entry with technical details about the player, and one about each of their items. */
async function enrichJournal(db: Database, own: Own): Promise<void> {
  const entries = [
    { messageKey: 'player_paused', playerId: own.player.id },
    { messageKey: 'backtest_request_created', backtestRequestId: own.request.id },
    { messageKey: 'import_saved', importId: own.imported.id },
    { messageKey: 'case_excluded', caseId: own.validCase.id },
    { messageKey: 'historical_event_corrected', playerEventId: own.historicalEvent.id },
  ] as const;
  await db.transaction(async (tx) => {
    for (const entry of entries) {
      await record(tx, { ...entry, technicalDetails: { operation: 'correction', items: 1 } });
    }
  });
}

/**
 * Two players side by side, each with a row in every table that Lot 1 fills, the event of
 * the second corrected from the first, a pending job of the first alone and one of both,
 * and an earlier withdrawal of the first, with its fingerprint and the counter at 1.
 */
async function twoPlayers(db: Database) {
  const erased = await seeded(db, ERASED_KEY);
  const kept = await seeded(db, KEPT_KEY);
  for (const [own, key] of [
    [erased, ERASED_KEY],
    [kept, KEPT_KEY],
  ] as const) {
    await enrichIdentity(db, own, key);
    await enrichCase(db, own);
    await enrichTraces(db, own);
    await enrichJournal(db, own);
  }
  await db.insert(eventCorrections).values({
    playerEventId: kept.historicalEvent.id,
    field: 'player',
    beforeValue: erased.player.id,
    afterValue: kept.player.id,
  });
  await db.insert(recalculationJobs).values(
    [[erased.player.id], [erased.player.id, kept.player.id]].map((playerIds) => ({
      scope: 'import' as const,
      cause: 'new_cases' as const,
      playerIds,
    })),
  );
  await insertWithdrawalFingerprint(db, {
    playerId: erased.player.id,
    eventTypeId: 'birthday',
    reference: toIsoDate('2025-10-26'),
  });
  await insertWithdrawnEventCount(db, 1);
  return { erased, kept };
}

const COUNTER = 'withdrawn_event_counter';
const DIRECTORY = ['player_directory_entries', 'player_directory_teams'];

// Every table that names the first player before the erasure: the one list written by hand,
// so that a table which the seed leaves empty, or a new one, fails the test.
const NAMING_TABLES = `
  backtest_coverage_periods backtest_request_events backtest_request_types backtest_requests
  box_scores calendar_derivation_requests case_history_entries case_manual_decisions
  case_review_flags case_triggered_criteria cases drafts event_corrections event_import_warnings
  event_sources events followed_players import_event_outcomes import_possible_duplicates imports
  journal_entries journal_technical_details mapping_candidates outbox_facts
  player_directory_entries player_directory_teams player_indicators player_name_variants
  player_status_changes player_team_changes profile_value_versions recalculation_jobs
  restore_report_events sensitivity_profiles stat_corrections stats_source_mappings tally_exits
  type_occurrences verdict_history_entries
`
  .trim()
  .split(/\s+/u);
// The columns by which an entry of the journal names the player or one of their items.
const REFERENCES = ['player_id', 'player_event_id', 'backtest_request_id', 'import_id', 'case_id'];
const NO_REFERENCE = Object.fromEntries(REFERENCES.map((column) => [column, null]));

/**
 * Runs `erase` on the first of `twoPlayers` and gives what the whole database shows: the
 * tables that named that player before and after it, the rows that went and those that had
 * to go, the tables written, and in them the correction emptied, the entries of the
 * journal that named that player beside what they had to become, the jobs left or added,
 * and the new entries, as their message and references.
 */
async function scanned(
  db: Database,
  { erased }: Readonly<{ erased: Own }>,
  erase: () => Promise<unknown>,
) {
  const keys = await foreignKeysOf(db);
  const { id, name } = erased.player;
  const marks = [id, name, variantOf(ERASED_KEY), sourceRefOf(ERASED_KEY)];
  const before = await contentOf(db);
  const answer = await erase();
  const after = await contentOf(db);
  const named = rowsNaming(before, keys, marks);
  const gone = rowsBeyond(before, after).filter(({ table }) => table !== COUNTER);
  const written = rowsBeyond(after, before);
  const scrubbed = valuesOf(named, 'journal_entries').map((entry) => ({
    ...entry,
    ...NO_REFERENCE,
  }));
  const entries = valuesOf(written, 'journal_entries');
  return {
    answer,
    namedBefore: tablesOf(named),
    namedAfter: tablesOf(rowsNaming(after, keys, marks)),
    gone: linesOf(gone),
    toGo: linesOf(named.filter(({ table }) => !DIRECTORY.includes(table))),
    writtenIn: tablesOf(written),
    corrections: valuesOf(written, 'event_corrections').map((row) => [
      row['before_value'],
      row['after_value'],
    ]),
    scrubbed,
    entriesKept: entries.slice(0, scrubbed.length),
    jobs: valuesOf(written, 'recalculation_jobs').map((row) => [
      row['scope'],
      row['player_ids'],
      row['cause'],
    ]),
    newEntries: entries
      .slice(scrubbed.length)
      .map((row) => [row['message_key'], ...REFERENCES.map((column) => row[column])]),
  };
}

type Scan = Awaited<ReturnType<typeof scanned>>;

/** What `scan` shows once nothing but the directory names the player, and `written` alone is new. */
const erasedAs = (
  scan: Scan,
  { kept }: Readonly<{ kept: Own }>,
  written: Pick<Scan, 'answer' | 'writtenIn' | 'jobs' | 'newEntries'>,
): Scan => ({
  namedBefore: NAMING_TABLES,
  namedAfter: DIRECTORY,
  gone: scan.toGo,
  toGo: scan.toGo,
  corrections: [[null, kept.player.id]],
  scrubbed: scan.scrubbed,
  entriesKept: scan.scrubbed,
  ...written,
});

/** What the ledger holds: the counter, and whether it knows the player `playerId`. */
const ledgerOf = async (db: Database, playerId: string) => ({
  counter: await withdrawnEventCount(db),
  isKnown: await isDeletedPlayer(db, playerId),
});

describe('the erasure of a player', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it('[JOU-24] [CA-JOU-16] [CL-JOU-06] [CL-JOU-07] [CL-JOU-24] deletes every row that names the withdrawn player, whatever its table, keeps every other row as it was, and writes the counter, one deleted-player entry, one full job and one entry that names nobody', async () => {
    const db = await database();
    const players = await twoPlayers(db);
    const playerId = players.erased.player.id;
    const { expectedVersion } = await changedBy(db, playerId, withdraw);

    const scan = await scanned(db, players, async () =>
      deletePlayerData(db, playerId, expectedVersion),
    );

    expect(scan).toStrictEqual(
      erasedAs(scan, players, {
        answer: NOTHING_DELETED,
        writtenIn: [
          'deleted_player_entries',
          'event_corrections',
          'journal_entries',
          'recalculation_jobs',
          COUNTER,
        ],
        jobs: [
          ['import', [players.kept.player.id], 'new_cases'],
          ['full', null, 'recalculation'],
        ],
        newEntries: [['player_data_deleted', null, null, null, null, null]],
      }),
    );
    await expect(ledgerOf(db, playerId)).resolves.toStrictEqual({ counter: 3, isKnown: true });
  });

  it('[JOU-24] [CL-JOU-07] deletes a withdrawn player with no event, and leaves the counter as it was', async () => {
    const db = await database();
    const { id } = await insertUnmappedPlayer(db, { displayName: 'Corwin Tallis' });
    const { expectedVersion } = await changedBy(db, id, withdraw);

    await expect(deletePlayerData(db, id, expectedVersion)).resolves.toStrictEqual(NOTHING_DELETED);

    const jobs = await db.select({ scope: recalculationJobs.scope }).from(recalculationJobs);
    expect({ jobs, players: await db.select().from(followedPlayers) }).toStrictEqual({
      jobs: [{ scope: 'full' }],
      players: [],
    });
    await expect(ledgerOf(db, id)).resolves.toStrictEqual({ counter: 0, isKnown: true });
  });

  // How the paused player of the instance comes to the status that a backup held.
  const RESTORED = [
    { status: 'active', bring: async (db: Database, id: string) => changedBy(db, id, reactivate) },
    { status: 'paused', bring: shown },
    { status: 'withdrawn', bring: async (db: Database, id: string) => changedBy(db, id, withdraw) },
  ] as const;

  it.each(RESTORED)(
    '[CL-TRV-06] [CL-JOU-06] erases again a restored player who is $status, at any version, with no growth of the counter, no deleted-player entry, no job and no journal entry',
    async ({ status, bring }) => {
      const db = await database();
      const players = await twoPlayers(db);
      const { id } = players.erased.player;
      await bring(db, id);
      const [row] = await db.select().from(followedPlayers).where(eq(followedPlayers.id, id));

      const scan = await scanned(db, players, async () =>
        db.transaction(async (tx) => erasePlayer(tx, id, RESTORE)),
      );

      expect({ status: row?.status, isFirstVersion: row?.rowVersion === 1 }).toStrictEqual({
        status,
        isFirstVersion: false,
      });
      expect(scan).toStrictEqual(
        erasedAs(scan, players, {
          answer: ok(undefined),
          writtenIn: ['event_corrections', 'journal_entries', 'recalculation_jobs'],
          jobs: [['import', [players.kept.player.id], 'new_cases']],
          newEntries: [],
        }),
      );
      await expect(ledgerOf(db, id)).resolves.toStrictEqual({ counter: 1, isKnown: false });
    },
  );

  it('[CL-TRV-06] [CL-TEL-09] gives the erasers of a restored player no list of sent messages, and refuses only a player gone', async () => {
    const db = await database();
    const { player } = await seeded(db, ERASED_KEY);
    const given: unknown[] = [];
    const erase = async (playerId: string) =>
      db.transaction(async (tx) =>
        erasePlayerWith(tx, playerId, {
          variant: RESTORE,
          playerErasers: [
            async (_tx, id, sentMessageIds) => {
              await Promise.resolve();
              given.push([id, sentMessageIds]);
              return ok(undefined);
            },
          ],
          eraseEvent: async (eventTx, eventId, variant) => {
            given.push(variant);
            return eraseEventWithScope(eventTx, eventId, variant);
          },
        }),
      );

    await expect(erase(player.id)).resolves.toStrictEqual(ok(undefined));

    expect(given).toStrictEqual([RESTORE, RESTORE, [player.id, null]]);
    for (const gone of [player.id, 'not-an-identifier']) {
      await expect(erase(gone)).resolves.toStrictEqual(err({ kind: 'no_longer_exists' }));
    }
    expect(given).toHaveLength(3);
  });

  it('[CL-TRV-06] keeps the erasure of a restored player out of the barrel', async () => {
    const barrel = await import('.');

    expect(barrel).toHaveProperty('deletePlayerData');
    expect(barrel).not.toHaveProperty('erasePlayer');
  });
});

/** Notes in `statements` the text and parameters of every statement that `tx` sends from now on. */
function recordStatements(tx: Transaction, statements: string[]): void {
  Object.assign(tx._.session, {
    logger: {
      logQuery: (query: string, params: readonly unknown[]) => {
        statements.push(`${query} ${JSON.stringify(params)}`);
      },
    },
  });
}

describe('the order of the erasure', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it('[CA-JOU-16] [CL-TRV-10] locks the player, then their events in ascending id, then runs the journal step, the first case lock and the other steps in their order', async () => {
    const db = await database();
    const { player } = await seeded(db, ERASED_KEY);
    const { expectedVersion } = await changedBy(db, player.id, withdraw);
    const statements: string[] = [];

    await db.transaction(async (tx) => {
      recordStatements(tx, statements);
      const variant = { kind: 'player_deletion', expectedVersion, sentMessageIds: [] } as const;
      return erasePlayer(tx, player.id, variant);
    });

    const id = `["${player.id}"]`;
    const steps = [
      `select "id" from "followed_players" where "followed_players"."id" = $1 for update ${id}`,
      `select "id" from "events" where "events"."player_id" = $1 order by "events"."id" asc for update ${id}`,
      'update "journal_entries" set ',
      'delete from "events" ',
      'select "id" from "cases" where "cases"."id" = $1 for update ',
      'insert into "deleted_player_entries" ',
      'update "event_corrections" set ',
      'delete from "recalculation_jobs" ',
      'delete from "followed_players" ',
      'insert into "recalculation_jobs" ',
      'insert into "journal_entries" ',
    ];
    const places = steps.map((step) => statements.findIndex((text) => text.startsWith(step)));
    expect(places[0]).toBe(0);
    expect(places).toStrictEqual(places.toSorted((a, b) => a - b));
    expect(new Set(places).size).toBe(steps.length);
    // No other statement locks a row of an event or of a case before the events are locked.
    const locks = statements.filter((text) => text.includes(' for update '));
    expect(locks.slice(0, 2)).toStrictEqual(steps.slice(0, 2));
  });
});

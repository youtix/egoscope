// The audit of the journal (DSN-11, TRV-41), run by the unit suite alone: a world of invented
// events whose forbidden texts each hold a marker word found nowhere else in the repository,
// the real operations that write the journal, and the search of what the journal then holds
// and shows. `journal-audit-kinds.ts` judges the kinds of entries that the operations give,
// `journal-audit-leaks.ts` the markers, those of the secrets included.
import { asc, eq, gt, max } from 'drizzle-orm';

import { logIn } from '@/lib/auth';
import { backupStorage, fakeBackupStorage } from '@/lib/backup-storage';
import { exportJournal, runBackup } from '@/lib/backups';
import { journalEntries, journalTechnicalDetails, taskRuns } from '@/lib/db';
import { getEvent } from '@/lib/events';
import { enqueue } from '@/lib/games';
import { check, correctHistorical, deleteHistorical } from '@/lib/imports';
import { exportText, list } from '@/lib/journal';
import { fakeLinkCheck } from '@/lib/link-check';
import { getParam, resetParam, setParam } from '@/lib/params';
import { execute } from '@/lib/scheduler';
import { requestFullRecalculation } from '@/lib/sensitivity';
import { fakeStatsSource } from '@/lib/stats-source';
import { registry } from '@/lib/tasks';
import {
  insertBoxScores,
  insertEventSource,
  insertEventType,
  insertHistoricalEvent,
  insertImport,
  insertLeagueSeason,
  insertPlayer,
  insertRequest,
} from '@/lib/testing';
import { endOfLocalDay, now, startOfLocalDay, toEpochMs, toIsoDate } from '@/lib/time';
import { bumpCounter } from '@/lib/wake-plan';
import { withdrawEvent } from '@/lib/withdrawal';
import fixtures from '@data/fixtures/events/journal-audit/world.json';

import type { Database, Transaction } from '@/lib/db';
import type { FixedClock } from '@/lib/time';

const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;
const SEASON = '2024-25';
const PASS_ID = '00000000-0000-4000-8000-000000000268';

const PARIS = 'Europe/Paris';
const AFTERNOON_HOUR = 16;

/**
 * The instant at which the audit starts, Tuesday 24 November 2026 at 16:00 in Paris: its
 * operations end before 15:00 the next day, so that no pass meets the statistics update.
 */
export const AUDIT_START = toEpochMs(
  startOfLocalDay(toIsoDate('2026-11-24'), PARIS) + AFTERNOON_HOUR * HOUR_MS,
);

/** What the operations of the audit work on: its database, its clock and the rows of the fixtures. */
export type AuditWorld = Readonly<{
  db: Database;
  clock: FixedClock;
  requestId: number;
  /** The event that the audit corrects, then withdraws. */
  correctedId: number;
  /** The event that the audit deletes by hand. */
  deletedId: number;
}>;

/** The run of an operation of the audit, which says whether it ended as expected. */
type OperationRun = (world: AuditWorld) => Promise<boolean>;

/** Writes the event of `facts` and its source, whose link counts as checked already. */
async function seedEvent(
  db: Database,
  ofImport: Readonly<{ playerId: string; originImportId: number }>,
  facts: typeof fixtures.corrected,
): Promise<number> {
  const { referenceDateOn, description, unverifiedNote, source } = facts;
  const { id } = await insertHistoricalEvent(db, {
    ...ofImport,
    overrides: { referenceDateOn, description, unverifiedNote },
  });
  await insertEventSource(db, {
    playerEventId: id,
    overrides: {
      ...source,
      cleanedUrl: source.url,
      publicationDateOn: referenceDateOn,
      linkCheckedAt: new Date(now()),
    },
  });
  return id;
}

/** The bounds of a call that the audit makes to the backup storage itself. */
const storageCall = () => ({
  deadline: toEpochMs(now() + HOUR_MS),
  signal: new AbortController().signal,
});

/**
 * Writes the world of the audit in `db`: the invented player with a season of games, the two
 * events of the fixtures, and a finished run of the daily statistics update and of the weekly
 * backup, so that neither comes due during the audit, whether or not it is in the registry.
 * The fake backup storage has its container, as once a first backup has run (TRV-50): the
 * purge lists the stored backups there, and a container that is missing opens an incident.
 */
export async function seedAuditWorld(db: Database, clock: FixedClock): Promise<AuditWorld> {
  await insertEventType(db);
  await insertLeagueSeason(db, SEASON);
  const { id: playerId } = await insertPlayer(db, { overrides: { displayName: fixtures.player } });
  await insertBoxScores(db, { playerId, source: 'p01', season: SEASON });
  const request = await insertRequest(db, { playerId });
  const { id: originImportId } = await insertImport(db, { request });
  const ofImport = { playerId, originImportId };
  const at = new Date(now() - HOUR_MS);
  const instants = { dueAt: at, startedAt: at, finishedAt: at };
  const run = { ...instants, trigger: 'scheduled', result: 'succeeded', passId: PASS_ID } as const;
  await db.insert(taskRuns).values([
    { ...run, taskKey: 'statistics-update' },
    { ...run, taskKey: 'backup' },
  ]);
  await fakeBackupStorage().ensureContainer(storageCall());
  return {
    db,
    clock,
    requestId: request.id,
    correctedId: await seedEvent(db, ofImport, fixtures.corrected),
    deletedId: await seedEvent(db, ofImport, fixtures.deleted),
  };
}

/** Runs one database pass of the scheduler over the application's tasks, and says whether it ran. */
export async function isPassRun({ db }: AuditWorld): Promise<boolean> {
  const { ok } = await execute(db, registry());
  return ok;
}

/** Records that the season's games are to be read from the statistics source. */
export async function requestSeasonGames({ db }: AuditWorld): Promise<void> {
  await enqueue(db, { kind: 'season_games', season: SEASON, isManualRefetch: false, priority: 2 });
}

/** Asks for a backup by hand, and says whether the storage failed it. */
export async function isBackupFailed({ db }: AuditWorld): Promise<boolean> {
  const access = { storage: backupStorage(), context: storageCall() };
  const backup = await runBackup(db, { kind: 'manual', ...access });
  return !backup.ok;
}

// The hours before each attempt of the fetch queue (STA-36), which together last longer than
// the delay after which the incident opens (STA-37).
const LATER_WAIT = 4;
const ATTEMPT_WAITS = [0, 1, LATER_WAIT, LATER_WAIT, LATER_WAIT];

async function isSourceOutageMet(world: AuditWorld): Promise<boolean> {
  fakeStatsSource().inject({ kind: 'outage', times: ATTEMPT_WAITS.length });
  await requestSeasonGames(world);
  let isRun = true;
  for (const hours of ATTEMPT_WAITS) {
    world.clock.advance(hours * HOUR_MS);
    isRun = (await isPassRun(world)) && isRun;
  }
  fakeStatsSource().clearFaults();
  return isRun;
}

/** The version of the event `id` as its page shows it (CL-IHM-18). */
async function shownVersion(tx: Transaction, id: number): Promise<number> {
  const event = await getEvent(tx, id);
  return event?.rowVersion ?? 0;
}

async function isCorrected({ db, correctedId }: AuditWorld): Promise<boolean> {
  const { source, ...texts } = fixtures.correction;
  const publication = { on: fixtures.corrected.referenceDateOn, time: null, timeZone: null };
  return db.transaction(async (tx) => {
    const expectedVersion = await shownVersion(tx, correctedId);
    const change = { ...texts, sources: [{ ...source, publication }], expectedVersion };
    const { ok } = await correctHistorical(tx, correctedId, change);
    return ok;
  });
}

async function isDeleted({ db, deletedId }: AuditWorld): Promise<boolean> {
  return db.transaction(async (tx) => {
    const expectedVersion = await shownVersion(tx, deletedId);
    const deletion = { reason: 'other', detail: fixtures.deleted.precision, expectedVersion };
    const { ok } = await deleteHistorical(tx, deletedId, deletion);
    return ok;
  });
}

/** Changes a parameter from its default, then puts the default back. */
async function isChangedAndReset(
  { db }: AuditWorld,
  key: 'display.listPageSize' | 'sensitivity.maxAttachmentDays',
  value: number,
): Promise<boolean> {
  return db.transaction(async (tx) => {
    const saved = await setParam(tx, { key, value, expectedVersion: 0 });
    const reset = await resetParam(tx, { key, expectedVersion: 1 });
    return saved.ok && reset.ok;
  });
}

/** Logs in `times` times with the wrong password of the fixtures, a minute apart, and says whether each was refused. */
async function isRefusedLogin({ clock }: AuditWorld, times: number): Promise<boolean> {
  let isRefused = true;
  for (let attempt = 0; attempt < times; attempt += 1) {
    clock.advance(MINUTE_MS);
    const { ok } = await logIn({ password: fixtures.wrongPassword, device: 'Phone' });
    isRefused &&= !ok;
  }
  return isRefused;
}

// After one refused login, four more reach the lockout (TRV-61), and one meets it.
const LOGINS_PAST_THE_LOCKOUT = 5;
const NO_DECISION = { mode: undefined, splitChoices: [], answers: [], declined: [], verdicts: [] };
const OTHER_PAGE_SIZE = 40;
const OTHER_WINDOW_DAYS = 5;
const NOT_FOUND = 404;

/**
 * The operations that the audit runs, by name and in this order (TRV-41): each is the
 * application's own, over the fakes of the outside services. The withdrawal comes last, so that
 * the entries of the others already name the event that it erases (CL-TRV-10).
 */
export const AUDIT_OPERATIONS: Readonly<Record<string, OperationRun>> = {
  'a pass after a refused trigger': async (world) => {
    await bumpCounter({ attempt: 'refused_trigger' }, now())();
    world.clock.advance(MINUTE_MS);
    return isPassRun(world);
  },
  'the correction of an event': isCorrected,
  'a link check that finds a source not found': async (world) => {
    fakeLinkCheck().answer(fixtures.correction.source.url, { status: NOT_FOUND });
    return isPassRun(world);
  },
  'a full recalculation': async (world) => {
    await world.db.transaction(async (tx) => requestFullRecalculation(tx, 'recalculation'));
    return isPassRun(world);
  },
  'an outage of the statistics source': isSourceOutageMet,
  'a failed call of the backup storage': async (world) => {
    fakeBackupStorage().failNext('ensureContainer', { kind: 'unavailable' });
    return isBackupFailed(world);
  },
  'the deletion of an event': isDeleted,
  'the change and the reset of a setting': async (world) =>
    isChangedAndReset(world, 'display.listPageSize', OTHER_PAGE_SIZE),
  'the change and the reset of a calculation parameter': async (world) =>
    isChangedAndReset(world, 'sensitivity.maxAttachmentDays', OTHER_WINDOW_DAYS),
  'a research result refused in full': async ({ db, requestId }) => {
    const pasted = { requestId, text: fixtures.pastedResult, decisions: NO_DECISION };
    const { ok } = await check(db, pasted);
    return !ok;
  },
  'a refused login': async (world) => isRefusedLogin(world, 1),
  'the lockout of logins': async (world) => isRefusedLogin(world, LOGINS_PAST_THE_LOCKOUT),
  'the withdrawal of an event': async ({ db, correctedId }) => {
    const { ok } = await withdrawEvent(db, correctedId);
    return ok;
  },
};

/** An entry of the journal as its table holds it. */
type StoredEntry = typeof journalEntries.$inferSelect;

/**
 * Runs `operations` over `world`, in order, and gives by name the entries that each wrote,
 * oldest first, as they are stored when it ends; throws when one does not end as expected,
 * since the audit then proves nothing.
 */
export async function runOperations(
  world: AuditWorld,
  operations: Readonly<Record<string, OperationRun>> = AUDIT_OPERATIONS,
): Promise<ReadonlyMap<string, readonly StoredEntry[]>> {
  const { db } = world;
  const written = new Map<string, readonly StoredEntry[]>();
  for (const [name, run] of Object.entries(operations)) {
    const [last] = await db.select({ id: max(journalEntries.id) }).from(journalEntries);
    if (!(await run(world))) {
      throw new Error(`The audit could not run ${name}.`);
    }
    const since = gt(journalEntries.id, last?.id ?? 0);
    const entries = db.select().from(journalEntries).where(since);
    written.set(name, await entries.orderBy(asc(journalEntries.id)));
  }
  return written;
}

/** A text that the journal must never hold, under the name by which a finding gives it. */
export type Marker = Readonly<{ name: string; text: string }>;

/** Where the audit reads the journal: its rows, its screen and its two exports. */
type JournalPlace = 'stored entry' | 'technical details' | 'journal list' | 'text' | 'export';

/** A marker found in the journal: where, in the entry of which message when the place says it, and its name alone. */
export type LeakFinding = Readonly<{
  place: JournalPlace;
  messageKey: string | null;
  marker: string;
}>;

type PlacedText = Omit<LeakFinding, 'marker'> & Readonly<{ text: string }>;

// Every day that an entry of the audit can have.
const DAYS = { from: toIsoDate('2020-01-01'), to: toIsoDate('2039-12-31') };
const PERIOD = { from: startOfLocalDay(DAYS.from, PARIS), to: endOfLocalDay(DAYS.to, PARIS) };
// More entries than the operations of the audit write.
const PAGE_SIZE = 1000;

const placed = (place: JournalPlace, messageKey: string | null, value: unknown): PlacedText => ({
  place,
  messageKey,
  text: JSON.stringify(value),
});

/** The rows of the journal, whole, and what its screen gives of each entry with its details. */
async function entryTexts(db: Database): Promise<readonly PlacedText[]> {
  const rows = await db
    .select({ entry: journalEntries, details: journalTechnicalDetails.details })
    .from(journalEntries)
    .leftJoin(
      journalTechnicalDetails,
      eq(journalTechnicalDetails.journalEntryId, journalEntries.id),
    );
  const timeZone = await getParam(db, 'display.timeZone');
  const page = await list(db, { timeZone, pageSize: PAGE_SIZE, withTechnicalDetails: true });
  if (page.entries.length !== rows.length) {
    throw new Error('The journal holds more entries than the audit reads.');
  }
  return [
    ...rows.map(({ entry }) => placed('stored entry', entry.messageKey, entry)),
    ...rows.map(({ entry, details }) => placed('technical details', entry.messageKey, details)),
    ...page.entries.map((view) => placed('journal list', view.messageKey, view)),
  ];
}

const linesOf = (place: JournalPlace, text: string) =>
  text.split('\n').map((line) => placed(place, null, line));

/** The lines of the journal's text and of its export, technical details included. */
async function exportedLines(db: Database): Promise<readonly PlacedText[]> {
  const timeZone = await getParam(db, 'display.timeZone');
  let text = '';
  const parts = exportText(db, { timeZone, period: PERIOD, withTechnicalDetails: true });
  for await (const part of parts) {
    text += part;
  }
  const download = await exportJournal({ ...DAYS, withTechnicalDetails: true });
  if (!download.ok) {
    throw new Error('The journal could not be exported.');
  }
  const exported = await new Response(download.value.body).text();
  return [...linesOf('text', text), ...linesOf('export', exported)];
}

/**
 * The markers that the journal of `db` holds or shows, whatever their letter case: in the rows
 * of `journal_entries` and of `journal_technical_details`, in each entry of the screen, and in
 * each line of the text and of the export of the journal (DSN-11, CL-DSN-11, TRV-64); none for
 * a journal that conforms. `exportJournal` reads the process database, which must be `db`.
 */
export async function leaksOf(
  db: Database,
  markers: readonly Marker[],
): Promise<readonly LeakFinding[]> {
  const texts = [...(await entryTexts(db)), ...(await exportedLines(db))];
  return texts.flatMap(({ place, messageKey, text }) =>
    markers
      .filter((marker) => text.toLowerCase().includes(marker.text.toLowerCase()))
      .map((marker) => ({ place, messageKey, marker: marker.name })),
  );
}

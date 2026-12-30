import { eq, isNotNull, max } from 'drizzle-orm';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import {
  backtestRequests,
  createTestDatabase,
  events,
  imports,
  journalEntries,
  serveTestDatabase,
} from '@/lib/db';
import { record } from '@/lib/journal';
import { DATABASE_TEST_TIMEOUT_MS } from '@/lib/testing';
import { fixedClock, installFakeClock } from '@/lib/time';
import saved from '@data/fixtures/events/journal-audit/saved-result.json';
import fixtures from '@data/fixtures/events/journal-audit/world.json';

import { FIXTURE_MARKERS } from './journal-audit-leaks';

import type { AuditWorld } from './journal-audit';

// The cookies of a device that has no session.
vi.mock(import('next/headers'), () => ({
  cookies: async () => {
    const server = await import('next/server');
    const outgoing = new server.NextResponse().cookies;
    return Object.assign(new server.NextRequest('https://egoscope.test/').cookies, {
      set: outgoing.set.bind(outgoing),
      delete: outgoing.delete.bind(outgoing),
    });
  },
}));

const PROCESS_FAKE = Symbol.for('egoscope.runtime-cache.process-fake');

/** The audit over the fakes of the outside services, and its world in a database of the test's own. */
async function openAudit() {
  vi.stubEnv('EGOSCOPE_FAKES', 'all');
  vi.stubEnv('VERCEL_DEPLOYMENT_ID', 'dpl_journal_audit');
  vi.stubEnv('INITIAL_PASSWORD', 'initial-'.repeat(2));
  vi.stubEnv('BACKUP_ENCRYPTION_KEY', Buffer.alloc(32, 3).toString('base64'));
  vi.stubGlobal(PROCESS_FAKE, undefined);
  vi.resetModules();
  const audit = {
    ...(await import('./journal-audit')),
    ...(await import('./journal-audit-operations')),
  };
  const clock = fixedClock(audit.AUDIT_START);
  onTestFinished(installFakeClock(clock));
  const database = await createTestDatabase();
  onTestFinished(database.close);
  onTestFinished(serveTestDatabase(database));
  const operations = Object.entries(audit.WHOLE_AUDIT);
  return { ...audit, operations, world: await audit.seedAuditWorld(database.db, clock) };
}

const SAVED_MARKERS = Object.entries(saved.markers).map(([name, text]) => ({ name, text }));

const NO_REFERENCE = {
  playerId: null,
  playerEventId: null,
  eventTypeId: null,
  backtestRequestId: null,
  importId: null,
  caseId: null,
  incidentId: null,
  taskRunId: null,
  lot2ObjectKind: null,
  lot2ObjectId: null,
};

/** The identifier of the last import, which the audit saved. */
async function savedImportId({ db }: AuditWorld) {
  const [last] = await db.select({ id: max(imports.id) }).from(imports);
  return last?.id;
}

/** The player of the world and their request, with the event that the import saved and its case. */
async function savedStateOf({ db, requestId }: AuditWorld) {
  const ofRequest = eq(backtestRequests.id, requestId);
  const [request] = await db.select().from(backtestRequests).where(ofRequest);
  const [event] = await db.select().from(events).where(isNotNull(events.caseId));
  if (request === undefined || event === undefined || event.caseId === null) {
    throw new Error('The import of the audit left no event in a case.');
  }
  const { playerId, reference } = request;
  return { playerId, reference, playerEventId: event.id, caseId: event.caseId };
}

/** What the entries of the journal name of a player, column by column, without the nulls. */
async function namedOf({ db }: AuditWorld) {
  const rows = await db.select().from(journalEntries);
  const columns = ['playerId', 'backtestRequestId', 'importId', 'playerEventId', 'caseId'] as const;
  return Object.fromEntries(
    columns.map((column) => [
      column,
      [...new Set(rows.map((row) => row[column]).filter((id) => id !== null))],
    ]),
  );
}

describe('the last operations of the audit', () => {
  it(
    '[TRV-41] gives an import saved, the statistics update and the deletion of a player their own entries, with their exact kind, category and parameters',
    { timeout: DATABASE_TEST_TIMEOUT_MS },
    async () => {
      const { operations, runOperations, world } = await openAudit();
      const saving = await runOperations(world, Object.fromEntries(operations.slice(-3, -2)));
      const importId = await savedImportId(world);
      const others = await runOperations(world, Object.fromEntries(operations.slice(-2)));
      const [ofUpdate = [], ofDeletion = []] = [...others.values()];
      const updateRuns = ofUpdate
        .map(({ messageKey, category, messageParams }) => [messageKey, category, messageParams])
        .filter((facts) => JSON.stringify(facts).includes('statistics-update'));
      const entry = (
        messageKey: string,
        references: Readonly<{ importId?: number | undefined }> = {},
      ): unknown =>
        expect.objectContaining({
          ...NO_REFERENCE,
          ...references,
          messageKey,
          category: 'user_action',
          messageParams: {},
        });

      expect([...saving.values()].flat()).toStrictEqual([entry('import_saved', { importId })]);
      expect(updateRuns).toStrictEqual([
        ['task_run_succeeded', 'task_pass', { task: 'statistics-update', trigger: 'scheduled' }],
      ]);
      expect(ofDeletion).toStrictEqual([entry('player_withdrawn'), entry('player_data_deleted')]);
    },
  );

  it('[DSN-11] takes for each forbidden text of the saved result a marker that it alone holds', () => {
    const texts = JSON.stringify(saved.result).toLowerCase();

    expect(SAVED_MARKERS.map(({ text }) => texts.split(text).length - 1)).toStrictEqual(
      Array.from({ length: 6 }, () => 1),
    );
  });

  it(
    '[DSN-11] [CL-DSN-11] finds no text of an event, of a source or of a result in the journal, after the first operations and after each of the last three',
    { timeout: DATABASE_TEST_TIMEOUT_MS },
    async () => {
      const { leaksOf, operations, runOperations, world } = await openAudit();
      const markers = [...FIXTURE_MARKERS, ...SAVED_MARKERS];
      await runOperations(world, Object.fromEntries(operations.slice(0, -3)));
      const lastThree = operations.slice(-3);
      const found = [];
      // The deletion also erases what the journal held of the player: each step has its search.
      for (const [name, run] of lastThree) {
        await runOperations(world, { [name]: run });
        found.push(...(await leaksOf(world.db, markers)));
      }

      expect(found).toStrictEqual([]);
    },
  );

  it(
    '[DSN-11] finds each forbidden text of the saved result that an entry holds',
    { timeout: DATABASE_TEST_TIMEOUT_MS },
    async () => {
      const { leaksOf, world } = await openAudit();
      const messageKey = 'service_call_failed';
      await world.db.transaction(async (tx) =>
        record(tx, {
          messageKey,
          params: { service: 'stats_source' },
          technicalDetails: { errorMessage: Object.values(saved.markers).join(' ') },
        }),
      );
      const found = await leaksOf(world.db, SAVED_MARKERS);
      const everyMarkerIn = (place: string, key: string | null) =>
        SAVED_MARKERS.map(({ name }) => ({ place, messageKey: key, marker: name }));

      expect(found).toStrictEqual([
        ...everyMarkerIn('technical details', messageKey),
        ...everyMarkerIn('journal list', messageKey),
        ...everyMarkerIn('text', null),
        ...everyMarkerIn('export', null),
      ]);
    },
  );

  it(
    '[CL-TRV-10] leaves no entry and no technical detail that names a deleted player, their requests, their imports, their events or their cases',
    { timeout: DATABASE_TEST_TIMEOUT_MS },
    async () => {
      const { leaksOf, operations, runOperations, world } = await openAudit();
      await runOperations(world, Object.fromEntries(operations.slice(0, -1)));
      const importId = await savedImportId(world);
      const { playerId, reference, playerEventId, caseId } = await savedStateOf(world);
      const [corrected, excluded] = ['historical_event_corrected', 'case_excluded'] as const;
      // The operations before the deletion leave no entry about an event that stays, nor about a case.
      await world.db.transaction(async (tx) => {
        const technicalDetails = { errorMessage: `${fixtures.player}, ${reference}` };
        await record(tx, { messageKey: corrected, playerEventId, technicalDetails });
        await record(tx, { messageKey: excluded, caseId, technicalDetails });
      });
      const markers = [
        { name: 'player', text: fixtures.player },
        { name: 'request', text: reference },
      ];
      const names = markers.map(({ name }) => name);
      const shownBefore = await leaksOf(world.db, markers);
      const namedBefore = await namedOf(world);
      await runOperations(world, Object.fromEntries(operations.slice(-1)));

      expect(namedBefore).toStrictEqual({
        playerId: [playerId],
        backtestRequestId: [world.requestId],
        importId: [importId],
        playerEventId: [playerEventId],
        caseId: [caseId],
      });
      const inList = { place: 'journal list' };
      expect(shownBefore.filter(({ place }) => !['text', 'export'].includes(place))).toStrictEqual([
        ...[corrected, excluded].flatMap((messageKey) =>
          names.map((marker) => ({ place: 'technical details', messageKey, marker })),
        ),
        ...[excluded, corrected].flatMap((messageKey) =>
          names.map((marker) => ({ ...inList, messageKey, marker })),
        ),
        { ...inList, messageKey: 'player_team_change_observed', marker: 'player' },
        { ...inList, messageKey: 'import_saved', marker: 'request' },
        { ...inList, messageKey: 'import_refused', marker: 'request' },
      ]);
      expect(await namedOf(world)).toStrictEqual({
        playerId: [],
        backtestRequestId: [],
        importId: [],
        playerEventId: [],
        caseId: [],
      });
      expect(await leaksOf(world.db, markers)).toStrictEqual([]);
    },
  );
});

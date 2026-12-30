import { eq, isNotNull } from 'drizzle-orm';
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

/** The player of the world with their request, and the event that the import saved with its case. */
async function theirsIn({ db, requestId }: AuditWorld) {
  const [request] = await db
    .select()
    .from(backtestRequests)
    .where(eq(backtestRequests.id, requestId));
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
      const written = await runOperations(world, Object.fromEntries(operations.slice(-3)));
      const [ofSave = [], ofUpdate = [], ofDeletion = []] = [...written.values()];
      const factsOf = (entries: typeof ofSave) =>
        entries.map((entry) => [entry.messageKey, entry.category, entry.messageParams]);
      const [importRow] = await world.db.select().from(imports);

      expect.soft(importRow).toBeUndefined();
      expect.soft(ofSave).toStrictEqual([
        expect.objectContaining({
          ...NO_REFERENCE,
          messageKey: 'import_saved',
          category: 'user_action',
          messageParams: {},
          importId: 2,
        }),
      ]);
      expect
        .soft(factsOf(ofUpdate))
        .toStrictEqual([
          ['task_run_succeeded', 'task_pass', { task: 'statistics-update', trigger: 'scheduled' }],
        ]);
      expect.soft(ofDeletion).toStrictEqual([
        expect.objectContaining({
          ...NO_REFERENCE,
          messageKey: 'player_withdrawn',
          category: 'user_action',
          messageParams: {},
        }),
        expect.objectContaining({
          ...NO_REFERENCE,
          messageKey: 'player_data_deleted',
          category: 'user_action',
          messageParams: {},
        }),
      ]);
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
      const { playerId, reference, playerEventId, caseId } = await theirsIn(world);
      // No operation before the deletion writes an entry about the player, a live event or a case.
      await world.db.transaction(async (tx) => {
        const technicalDetails = { errorMessage: `${fixtures.player}, ${reference}` };
        await record(tx, { messageKey: 'player_paused', playerId, technicalDetails });
        const corrected = 'historical_event_corrected';
        await record(tx, { messageKey: corrected, playerEventId, technicalDetails });
        await record(tx, { messageKey: 'case_excluded', caseId, technicalDetails });
      });
      const names = [fixtures.player, reference].map((text) => ({ name: text, text }));
      const before = await leaksOf(world.db, names);
      const namedBefore = await namedOf(world);
      await runOperations(world, Object.fromEntries(operations.slice(-1)));

      expect.soft(namedBefore).toStrictEqual({
        playerId: [playerId],
        backtestRequestId: [world.requestId],
        importId: [2],
        playerEventId: [playerEventId],
        caseId: [caseId],
      });
      expect.soft(before).toStrictEqual([]);
      expect.soft(await namedOf(world)).toStrictEqual({
        playerId: [],
        backtestRequestId: [],
        importId: [],
        playerEventId: [],
        caseId: [],
      });
      expect.soft(await leaksOf(world.db, names)).toStrictEqual([]);
    },
  );
});

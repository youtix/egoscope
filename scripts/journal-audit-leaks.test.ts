import { eq } from 'drizzle-orm';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { createTestDatabase, journalEntries, serveTestDatabase } from '@/lib/db';
import { isSecret } from '@/lib/env';
import { record } from '@/lib/journal';
import { DATABASE_TEST_TIMEOUT_MS } from '@/lib/testing';
import { fixedClock, installFakeClock } from '@/lib/time';
import fixtures from '@data/fixtures/events/journal-audit/world.json';

import { FIXTURE_MARKERS, secretMarkers } from './journal-audit-leaks';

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

/** The audit as a server that starts now loads it, and a clock at its start. */
async function loadAudit() {
  vi.stubGlobal(PROCESS_FAKE, undefined);
  vi.resetModules();
  const audit = {
    ...(await import('./journal-audit')),
    ...(await import('./journal-audit-leaks')),
  };
  const clock = fixedClock(audit.AUDIT_START);
  onTestFinished(installFakeClock(clock));
  return { ...audit, clock };
}

async function openDatabase() {
  const database = await createTestDatabase();
  onTestFinished(database.close);
  return database;
}

/** Answers every request with `status()` and a body that repeats `markers` and the request. */
function stubNetwork(status: () => number, markers: readonly string[]) {
  const received: { host: string; authorization: string | null }[] = [];
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    const authorization = request.headers.get('authorization');
    received.push({ host: new URL(request.url).host, authorization });
    const message = [authorization, await request.text(), ...markers].join(' ');
    return Response.json({ message }, { status: status() });
  });
  return received;
}

describe('the texts that the journal never holds', () => {
  it('[DSN-11] takes for each forbidden text of the fixtures a marker that it alone holds', () => {
    const { markers, ...world } = fixtures;
    const texts = JSON.stringify(world).toLowerCase();

    expect(Object.values(markers).map((word) => texts.split(word).length - 1)).toStrictEqual(
      Array.from({ length: 18 }, () => 1),
    );
  });

  it(
    '[DSN-11] [CL-DSN-11] finds no text of an event, of a source or of a pasted result in the journal after every operation of the audit',
    { timeout: DATABASE_TEST_TIMEOUT_MS },
    async () => {
      vi.stubEnv('EGOSCOPE_FAKES', 'all');
      vi.stubEnv('VERCEL_DEPLOYMENT_ID', 'dpl_journal_audit');
      vi.stubEnv('INITIAL_PASSWORD', 'initial-'.repeat(2));
      vi.stubEnv('BACKUP_ENCRYPTION_KEY', Buffer.alloc(32, 3).toString('base64'));
      const { clock, leaksOf, runOperations, seedAuditWorld } = await loadAudit();
      const database = await openDatabase();
      onTestFinished(serveTestDatabase(database));
      const world = await seedAuditWorld(database.db, clock);
      await runOperations(world);

      expect(await leaksOf(world.db, FIXTURE_MARKERS)).toStrictEqual([]);
    },
  );

  it(
    '[DSN-11] [TRV-64] finds a marker in a parameter and in the technical details, and names it without its text',
    { timeout: DATABASE_TEST_TIMEOUT_MS },
    async () => {
      const { leaksOf } = await loadAudit();
      const database = await openDatabase();
      onTestFinished(serveTestDatabase(database));
      const { db } = database;
      await db.transaction(async (tx) => {
        await record(tx, {
          messageKey: 'stats_status_unknown',
          params: { status: 'A Quarnlo day' },
        });
        await record(tx, {
          messageKey: 'service_call_failed',
          params: { service: 'stats_source' },
          technicalDetails: { errorMessage: 'the body said brevisk' },
        });
      });
      const [status, call] = ['stats_status_unknown', 'service_call_failed'];

      expect(await leaksOf(db, FIXTURE_MARKERS)).toStrictEqual([
        { place: 'stored entry', messageKey: status, marker: 'description' },
        { place: 'technical details', messageKey: call, marker: 'unverified note' },
        { place: 'journal list', messageKey: call, marker: 'unverified note' },
        { place: 'journal list', messageKey: status, marker: 'description' },
        { place: 'text', messageKey: null, marker: 'description' },
        { place: 'text', messageKey: null, marker: 'unverified note' },
        { place: 'export', messageKey: null, marker: 'description' },
        { place: 'export', messageKey: null, marker: 'unverified note' },
      ]);
    },
  );

  it('[TRV-64] refuses a variable whose form no marker has, rather than leave it out', () => {
    expect(() => secretMarkers(['LOG_LEVEL'])).toThrow(
      'No marker has the form that LOG_LEVEL asks',
    );
  });

  it(
    '[DSN-11] [TRV-64] [TRV-41] finds no secret and no error body in the journal after the real services fail',
    { timeout: DATABASE_TEST_TIMEOUT_MS },
    async () => {
      const names = Object.keys(process.env).filter((name) => isSecret(name));
      expect(names).toStrictEqual(
        expect.arrayContaining(['FINGERPRINT_KEY', 'CRON_SECRET', 'BACKUP_GITHUB_TOKEN']),
      );
      const secrets = secretMarkers(names);
      for (const { name, value } of secrets) {
        vi.stubEnv(name, value);
      }
      vi.stubEnv('EGOSCOPE_FAKES', '');
      vi.stubEnv('BACKUP_GITHUB_REPOSITORY', 'quiet-owner/archive-vault');
      const markers = [...FIXTURE_MARKERS, ...secrets];
      const forbidden = [
        ...FIXTURE_MARKERS.map(({ text }) => text),
        ...secrets.map((s) => s.value),
      ];
      let status = 0;
      const received = stubNetwork(() => status, forbidden);
      const { clock, isEveryServiceFailed, seedAuditWorld } = await loadAudit();
      const database = await openDatabase();
      const { db } = database;
      const world = await seedAuditWorld(db, clock);

      const isFailed = await isEveryServiceFailed(world, [500, 401], (next) => {
        status = next;
      });

      expect(isFailed).toBe(true);
      // A server without these secrets reads the journal back, so that nothing is masked on the way.
      vi.unstubAllEnvs();
      const { leaksOf } = await loadAudit();
      onTestFinished(serveTestDatabase(database));
      expect(await leaksOf(db, markers)).toStrictEqual([]);
      const failures = await db
        .select({ params: journalEntries.messageParams })
        .from(journalEntries)
        .where(eq(journalEntries.messageKey, 'service_call_failed'))
        .orderBy(journalEntries.id);
      expect(failures.map(({ params }) => params)).toStrictEqual([
        { service: 'stats_source' },
        { service: 'backup_storage' },
        { service: 'stats_source' },
        { service: 'backup_storage' },
      ]);
      const token = secrets.find(({ name }) => name === 'BACKUP_GITHUB_TOKEN')?.value ?? '';
      expect(received).toContainEqual({ host: 'api.github.com', authorization: `Bearer ${token}` });
    },
  );
});

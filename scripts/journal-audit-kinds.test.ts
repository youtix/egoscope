import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { createTestDatabase, serveTestDatabase } from '@/lib/db';
import { DATABASE_TEST_TIMEOUT_MS } from '@/lib/testing';
import { fixedClock, installFakeClock } from '@/lib/time';

import { JOURNAL_KINDS, kindsAtOdds } from './journal-audit-kinds';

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
  return { ...audit, world: await audit.seedAuditWorld(database.db, clock) };
}

const LISTED = Object.entries(JOURNAL_KINDS)
  .filter(([, { kind }]) => kind === 'produced')
  .map(([messageKey]) => messageKey);

const provenBy = (file: string) => ({ kind: 'proven', test: `src/lib/players/${file}` }) as const;

describe('the kinds of entries of the journal', () => {
  it(
    '[TRV-41] finds each kind of entry of the application where its standing says it is proven',
    { timeout: DATABASE_TEST_TIMEOUT_MS },
    async () => {
      const { WHOLE_AUDIT, runOperations, world } = await openAudit();
      const written = await runOperations(world, WHOLE_AUDIT);
      const produced = new Set([...written.values()].flat().map(({ messageKey }) => messageKey));

      expect(kindsAtOdds(produced)).toStrictEqual([]);
    },
  );

  it('[TRV-41] names a kind that the audit produced and the record does not hold, or holds otherwise', () => {
    expect(
      kindsAtOdds(new Set([...LISTED, 'kind_without_standing', 'player_added'])),
    ).toStrictEqual([
      { messageKey: 'kind_without_standing', problem: 'produced_but_not_listed' },
      { messageKey: 'player_added', problem: 'produced_but_not_listed' },
    ]);
  });

  it('[TRV-41] names a kind listed as produced that no operation gave', () => {
    const given = LISTED.filter((messageKey) => messageKey !== 'parameter_reset');

    expect(kindsAtOdds(new Set(given))).toStrictEqual([
      { messageKey: 'parameter_reset', problem: 'listed_but_not_produced' },
    ]);
  });

  it('[TRV-41] names a kind whose test is missing or does not name it', () => {
    const kinds = Object.fromEntries([
      ['player_added', provenBy('no-such-file.test.ts')],
      ['player_paused', provenBy('add.test.ts')],
      ['player_reactivated', provenBy('status.test.ts')],
    ]);

    expect(kindsAtOdds(new Set(), kinds)).toStrictEqual([
      { messageKey: 'player_added', problem: 'test_does_not_name_it' },
      { messageKey: 'player_paused', problem: 'test_does_not_name_it' },
    ]);
  });
});

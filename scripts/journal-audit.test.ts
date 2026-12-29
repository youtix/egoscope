import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { createTestDatabase, serveTestDatabase } from '@/lib/db';
import { list } from '@/lib/journal';
import { DATABASE_TEST_TIMEOUT_MS } from '@/lib/testing';
import { fixedClock, installFakeClock } from '@/lib/time';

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
  const audit = await import('./journal-audit');
  const clock = fixedClock(audit.AUDIT_START);
  onTestFinished(installFakeClock(clock));
  const database = await createTestDatabase();
  onTestFinished(database.close);
  onTestFinished(serveTestDatabase(database));
  return { ...audit, world: await audit.seedAuditWorld(database.db, clock) };
}

const wrongLogin = ['login_refused', 'login_refused', {}];
const failedCall = (service: string) => ['service_call_failed', 'service_failure', { service }];
const opened = (kind: string) => ['incident_opened', 'incident', { incident: { kind } }];
const recalculated = (cause: string) => [
  'profiles_recalculated',
  'profile_recalculation',
  { cause, profileCount: 1 },
];
const parameter = (key: string, name: string, [oldValue, newValue]: readonly [string, string]) => [
  key,
  'parameter_change',
  { parameter: name, oldValue, newValue },
];
const LOCKED_UNTIL = { lockedUntilAt: Date.UTC(2026, 10, 25, 4, 21) };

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

describe('the operations of the audit', () => {
  it(
    '[TRV-41] [TRV-65] [CL-TRV-25] [CL-TRV-31] gives each operation its own entries, with their exact kind, category and parameters',
    { timeout: DATABASE_TEST_TIMEOUT_MS },
    async () => {
      const { AUDIT_START, runOperations, world } = await openAudit();
      const written = [...(await runOperations(world))];
      const runs = written
        .flatMap(([, entries]) => entries)
        .filter(({ messageKey }) => messageKey === 'task_run_succeeded');
      const refused = written[0]?.[1].find(({ messageKey }) => messageKey === 'trigger_refused');
      const facts = written.map(([name, entries]) => [
        name,
        ...entries
          .filter(({ messageKey }) => messageKey !== 'task_run_succeeded')
          .map((entry) => [entry.messageKey, entry.category, entry.messageParams]),
      ]);

      // The refused call, at its own instant, a minute before the pass that journals it.
      expect(refused?.occurredAt.getTime()).toBe(AUDIT_START);
      expect(runs.map(({ category, messageParams }) => [category, messageParams])).toContainEqual([
        'task_pass',
        { task: 'purge', trigger: 'scheduled' },
      ]);
      expect(facts).toStrictEqual([
        ['a pass after a refused trigger', ['trigger_refused', 'trigger_refused', {}]],
        ['the correction of an event', ['historical_event_corrected', 'user_action', {}]],
        [
          'a link check that finds a source not found',
          recalculated('event_corrected_or_removed'),
          ['links_checked', 'task_pass', { checkedCount: 1, notFoundCount: 1 }],
        ],
        ['a full recalculation', recalculated('recalculation')],
        [
          'an outage of the statistics source',
          ...Array.from({ length: 5 }, () => failedCall('stats_source')),
          opened('stats_source_unavailable'),
        ],
        [
          'a failed call of the backup storage',
          failedCall('backup_storage'),
          opened('backup_failed'),
        ],
        ['the deletion of an event', ['historical_event_deleted', 'user_action', {}]],
        [
          'the change and the reset of a setting',
          parameter('parameter_changed', 'List page size', ['50 items', '40 items']),
          parameter('parameter_reset', 'List page size', ['40 items', '50 items']),
        ],
        [
          'the change and the reset of a calculation parameter',
          parameter('calculation_parameter_changed', 'Attachment window', ['10 days', '5 days']),
          parameter('calculation_parameter_reset', 'Attachment window', ['5 days', '10 days']),
        ],
        [
          'a research result refused in full',
          ['import_refused', 'import_refused', { refusal: 'no_result_found', sizeBytes: 72 }],
        ],
        ['a refused login', wrongLogin],
        [
          'the lockout of logins',
          ...Array.from({ length: 4 }, () => wrongLogin),
          ['login_locked', 'login_lockout', LOCKED_UNTIL],
          opened('logins_refused'),
          ['login_refused_while_locked', 'login_refused', LOCKED_UNTIL],
        ],
        ['the withdrawal of an event', ['event_withdrawn', 'user_action', {}]],
      ]);
    },
  );

  it(
    '[TRV-41] [CL-TRV-10] names events and players by reference alone, which reads as gone after a withdrawal',
    { timeout: DATABASE_TEST_TIMEOUT_MS },
    async () => {
      const { AUDIT_OPERATIONS, leaksOf, runOperations, world } = await openAudit();
      const names = ['Tesselby', 'Media storm', 'Wed 20 Nov 2024'];
      const markers = names.map((text) => ({ name: text, text }));
      const operations = Object.entries(AUDIT_OPERATIONS);
      const written = await runOperations(world, Object.fromEntries(operations.slice(0, -1)));
      const named = await leaksOf(world.db, markers);
      const last = await runOperations(world, Object.fromEntries(operations.slice(-1)));
      const reading = { timeZone: 'Europe/Paris', pageSize: 100, withTechnicalDetails: true };
      const { entries } = await list(world.db, reading);
      const textOf = (key: string) => entries.find(({ messageKey }) => messageKey === key)?.text;
      const corrected = 'historical_event_corrected';

      expect([...written.values()].flat()).toContainEqual(
        expect.objectContaining({ messageKey: corrected, playerEventId: world.correctedId }),
      );
      // Before the withdrawal the screen names the event from its reference; the rows never do.
      expect(named.filter(({ place }) => !['text', 'export'].includes(place))).toStrictEqual(
        names.map((marker) => ({ place: 'journal list', messageKey: corrected, marker })),
      );
      expect(await leaksOf(world.db, markers)).toStrictEqual([]);
      expect([textOf(corrected), textOf('event_withdrawn')]).toStrictEqual([
        'You corrected an item that no longer exists. Its case and the profiles concerned are recalculated. What to do: nothing.',
        'An event was withdrawn. It and every trace of it are erased, and the profiles are recalculated. What to do: nothing.',
      ]);
      expect([...last.values()].flat()).toStrictEqual([
        expect.objectContaining({
          ...NO_REFERENCE,
          messageKey: 'event_withdrawn',
          messageParams: {},
        }),
      ]);
    },
  );

  it(
    '[TRV-41] stops on an operation that does not end as expected, which would prove nothing',
    { timeout: DATABASE_TEST_TIMEOUT_MS },
    async () => {
      const { runOperations, world } = await openAudit();
      const operations = {
        'a refused one': vi.fn<() => Promise<boolean>>().mockResolvedValue(false),
      };

      await expect(runOperations(world, operations)).rejects.toThrow('could not run a refused one');
    },
  );
});

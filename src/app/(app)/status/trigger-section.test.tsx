import { render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { storedValueOf } from '@/lib/params';
import { noQueryDatabase } from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import type { DatabaseResult } from '@/lib/db';
import type { NoQueryDatabase } from '@/lib/testing';
import type { EpochMs } from '@/lib/time';

// The section reads the screen's context, whose parameters are the defaults here but for the
// zone that a test sets, then the runtime cache alone: its database refuses every query.
const harness = vi.hoisted(() => ({
  getDb: vi.fn<() => Promise<DatabaseResult>>(),
  zone: vi.fn<() => string | undefined>(),
}));
vi.mock(import('@/lib/db'), async (importOriginal) => ({
  ...(await importOriginal()),
  getDb: harness.getDb,
}));
vi.mock(import('@/lib/params'), async (importOriginal) => ({
  ...(await importOriginal()),
  getParams: async () => {
    await Promise.resolve();
    return {
      get: (key) => storedValueOf(key, key === 'display.timeZone' ? harness.zone() : undefined),
    };
  },
}));

// Wednesday 25 November 2026, 10:00 UTC: 11:00 in Paris, 05:00 in New York.
const AT = toEpochMs(Date.UTC(2026, 10, 25, 10));
const SECOND_MS = 1000;
const MINUTE_MS = 60 * SECOND_MS;
const HOUR_MS = 60 * MINUTE_MS;
const DEPLOYMENT = 'dpl_test';
const A_DAY_IN_SECONDS = 86_400;

const before = (durationMs: number): EpochMs => toEpochMs(AT - durationMs);

/** The section, loaded afresh over the process's fake runtime cache, and what fills that cache. */
async function load() {
  vi.resetModules();
  vi.stubEnv('EGOSCOPE_FAKES', 'runtime-cache');
  vi.stubEnv('VERCEL_DEPLOYMENT_ID', DEPLOYMENT);
  vi.stubGlobal(Symbol.for('egoscope.runtime-cache.process-fake'), undefined);
  const { processFakeRuntimeCache } = await import('@/lib/runtime-cache');
  return {
    cache: processFakeRuntimeCache(),
    ...(await import('@/lib/wake-plan')),
    ...(await import('./trigger-section')),
  };
}

/** The value that the section shows for `term`. */
function fact(term: string): HTMLElement {
  const index = screen.getAllByRole('term').findIndex((shown) => shown.textContent === term);
  const value = screen.getAllByRole('definition')[index];
  if (value === undefined) {
    throw new Error(`The section shows no "${term}".`);
  }
  return value;
}

/** What the section says of the next wake-up. */
const nextWakeText = (): string | null => fact('Next wake-up').textContent;

describe('TriggerSection', () => {
  let database: NoQueryDatabase;

  beforeEach(() => {
    onTestFinished(installFakeClock(fixedClock(AT)));
    // Every query fails the test that makes it: the section stays off the database.
    database = noQueryDatabase();
    harness.getDb.mockResolvedValue({ ok: true, db: database.db });
    harness.zone.mockReturnValue(undefined);
  });

  it('[TRV-46] names its facts, in order, under the name of the service, without a query', async () => {
    const { recordTick, TriggerSection } = await load();
    await recordTick('external-trigger', before(MINUTE_MS));

    render(await TriggerSection());

    expect(screen.getByRole('heading', { level: 2, name: 'Task trigger' })).toBeVisible();
    expect(screen.getAllByRole('term').map((term) => term.textContent)).toStrictEqual([
      'Service status',
      'Last accepted call',
      'Last call of each caller',
      'Runtime cache',
      'Next wake-up',
    ]);
    expect(database.attempts()).toStrictEqual([]);
  });

  it('[TRV-32] [TRV-46] shows the trigger normal while its last accepted call is no older than twice the expected interval, with the last call of each caller, the latest first', async () => {
    const { recordTick, TriggerSection } = await load();
    await recordTick('vercel-cron/1.0', before(3 * 24 * HOUR_MS));
    await recordTick('external-trigger', before(10 * MINUTE_MS));

    render(await TriggerSection());

    expect(within(fact('Service status')).getByText('Normal')).toBeVisible();
    expect(within(fact('Last accepted call')).getByText('Wed 25 Nov 2026, 10:50')).toBeVisible();
    expect(within(fact('Last accepted call')).getByText('10 min ago')).toBeVisible();
    const callers = within(fact('Last call of each caller')).getAllByRole('listitem');
    expect(callers.map((caller) => caller.textContent)).toStrictEqual([
      'external-triggerWed 25 Nov 2026, 10:5010 min ago',
      'vercel-cron/1.0Sun 22 Nov 2026, 11:003 days ago',
    ]);
    expect(within(fact('Runtime cache')).getByText('Normal')).toBeVisible();
  });

  it('[TRV-32] [TRV-46] shows the trigger degraded once its last accepted call is older than twice the expected interval', async () => {
    const { recordTick, TriggerSection } = await load();
    await recordTick('external-trigger', before(10 * MINUTE_MS + 1));

    render(await TriggerSection());

    expect(within(fact('Service status')).getByText('Degraded')).toBeVisible();
    expect(within(fact('Runtime cache')).getByText('Normal')).toBeVisible();
  });

  it('[TRV-32] [TRV-46] shows the trigger degraded and says that no call is on record when none is', async () => {
    const { TriggerSection } = await load();

    render(await TriggerSection());

    expect(within(fact('Service status')).getByText('Degraded')).toBeVisible();
    expect(fact('Last accepted call')).toHaveTextContent(/^No call on record$/u);
    expect(fact('Last call of each caller')).toHaveTextContent(/^No call on record$/u);
  });

  it('[TRV-46] shows a call accepted between the instant of the screen and the read as one that has just come', async () => {
    const { recordTick, TriggerSection } = await load();
    await recordTick('external-trigger', toEpochMs(AT + SECOND_MS));

    render(await TriggerSection());

    expect(fact('Last accepted call')).toHaveTextContent(
      /^Wed 25 Nov 2026, 11:00less than 1 min ago$/u,
    );
  });

  it('[CL-TRV-02] writes the last accepted call, the last call of each caller and the next wake-up in the zone that the owner set', async () => {
    harness.zone.mockReturnValue('America/New_York');
    const { recordTick, TriggerSection, writePlan } = await load();
    await recordTick('vercel-cron/1.0', before(3 * 24 * HOUR_MS));
    await recordTick('external-trigger', before(10 * MINUTE_MS));
    await writePlan({
      computedAt: before(MINUTE_MS),
      entries: [{ task: 'purge', dueAt: toEpochMs(AT + HOUR_MS) }],
      probes: [],
    });

    render(await TriggerSection());

    expect(fact('Last accepted call')).toHaveTextContent(/^Wed 25 Nov 2026, 04:5010 min ago$/u);
    const callers = within(fact('Last call of each caller')).getAllByRole('listitem');
    expect(callers.map((caller) => caller.textContent)).toStrictEqual([
      'external-triggerWed 25 Nov 2026, 04:5010 min ago',
      'vercel-cron/1.0Sun 22 Nov 2026, 05:003 days ago',
    ]);
    expect(nextWakeText()).toBe('Wed 25 Nov 2026, 06:00');
  });

  it('[TRV-46] shows the runtime cache degraded while it fails, and as unknown what only it can say', async () => {
    const { cache, recordTick, TriggerSection } = await load();
    await recordTick('external-trigger', before(MINUTE_MS));
    cache.setAvailable(false);

    render(await TriggerSection());

    expect(within(fact('Runtime cache')).getByText('Degraded')).toBeVisible();
    expect(fact('Service status')).toHaveTextContent(/^Unknown$/u);
    expect(fact('Last accepted call')).toHaveTextContent(/^Unknown$/u);
    expect(fact('Last call of each caller')).toHaveTextContent(/^Unknown$/u);
    expect(fact('Next wake-up')).toHaveTextContent(
      /^The wake plan cannot be read while the runtime cache fails\.$/u,
    );
  });

  it.each([
    ['its earliest due instant', [2 * HOUR_MS, HOUR_MS], 'Wed 25 Nov 2026, 12:00'],
    ['since when it is due, from that very instant', [0], 'Due since Wed 25 Nov 2026, 11:00'],
    ['since when it is due, once it has passed', [-HOUR_MS], 'Due since Wed 25 Nov 2026, 10:00'],
    ['that no task is due', [], 'None planned: no task is due'],
  ])('[TRV-46] gives the next wake-up of the wake plan: %s', async (_case, delaysMs, text) => {
    const { TriggerSection, writePlan } = await load();
    await writePlan({
      computedAt: before(MINUTE_MS),
      entries: delaysMs.map((delayMs, index) => ({
        task: index === 0 ? 'purge' : 'link-check',
        dueAt: toEpochMs(AT + delayMs),
      })),
      probes: [],
    });

    render(await TriggerSection());

    expect(nextWakeText()).toBe(text);
  });

  it('[TRV-46] says why the wake plan cannot be used when there is none', async () => {
    const { TriggerSection } = await load();

    render(await TriggerSection());

    expect(nextWakeText()).toBe('No wake plan: the next call of the trigger checks the database.');
  });

  it('[TRV-46] says that there is no wake plan once the plan is invalidated', async () => {
    const { invalidate, TriggerSection, writePlan } = await load();
    await writePlan({
      computedAt: before(MINUTE_MS),
      entries: [{ task: 'purge', dueAt: toEpochMs(AT + HOUR_MS) }],
      probes: [],
    });
    await invalidate();

    render(await TriggerSection());

    expect(nextWakeText()).toBe('No wake plan: the next call of the trigger checks the database.');
  });

  it.each([
    [
      'the cache garbled it',
      { planned: true },
      'The wake plan is damaged: the next call of the trigger checks the database.',
    ],
    [
      'another deployment wrote it',
      { deploymentId: 'dpl_other', computedAt: AT, entries: [], probes: [] },
      'The wake plan is that of another version of the app: the next call of the trigger checks the database.',
    ],
    [
      'it is more than an hour old',
      { deploymentId: DEPLOYMENT, computedAt: AT - HOUR_MS - 1, entries: [], probes: [] },
      'The wake plan is more than an hour old: the next call of the trigger checks the database.',
    ],
  ])('[TRV-46] says why the wake plan cannot be used when %s', async (_case, stored, text) => {
    const { cache, PLAN_KEY, TriggerSection } = await load();
    await cache.set(PLAN_KEY, stored, A_DAY_IN_SECONDS);

    render(await TriggerSection());

    expect(nextWakeText()).toBe(text);
  });
});

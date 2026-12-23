import { render, screen, within } from '@testing-library/react';
import { and, eq, ne } from 'drizzle-orm';
import { redirect } from 'next/navigation';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { createTestDatabase, sensitivityProfiles } from '@/lib/db';
import { incrementWithdrawnEventCount } from '@/lib/events';
import { guardScreen } from '@/lib/navigation';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertEventType,
  insertPlayer,
  insertProfile,
  insertWithdrawnEventCount,
  leaguePlayerId,
} from '@/lib/testing';
import { toEpochMs } from '@/lib/time';

import MethodAndLimitsPage from './page';

import type { Database } from '@/lib/db';

// The guard proves itself on a database of its own (screen-guard.test.ts): the page owns
// the path it passes, that it calls the guard first, and that a redirect of the guard stops it.
vi.mock(import('@/lib/navigation'), async (importOriginal) => ({
  ...(await importOriginal()),
  guardScreen: vi.fn(),
}));
const { getDb } = vi.hoisted(() => ({ getDb: vi.fn() }));
vi.mock(import('@/lib/db'), async (importOriginal) => ({ ...(await importOriginal()), getDb }));

// Four invented players and five invented types give twenty pairs that reach the valid-case
// threshold, and a sixth type gives a pair that does not.
const PLAYERS = ['p01', 'p02', 'p03', 'p04'] as const;
const TYPES = ['type-a', 'type-b', 'type-c', 'type-d', 'type-e'];
const UNEVALUATED_TYPE = 'type-f';
// A profile of seven valid cases, above the threshold of five.
const SEVEN_VALID_CASES = { eventCount: 7, caseCount: 7, validCount: 7, historicalValidCount: 7 };
// 20 pairs × 4.55 % and × 0.27 %, which the screen writes with one decimal.
const TWENTY_PAIRS_CHANCE =
  'Verdicts chance alone would produce: about 0.9 at least possible, about 0.1 probable.';

/** A device with an open session. */
function signedIn(): void {
  vi.mocked(guardScreen).mockResolvedValue({
    id: 4,
    device: 'Phone',
    openedAt: toEpochMs(Date.UTC(2026, 10, 23, 9)),
    passwordStatus: 'chosen',
  });
}

/** A database of its own that the test closes, served to the page. */
async function openDatabase(): Promise<Database> {
  const database = await createTestDatabase();
  onTestFinished(database.close);
  signedIn();
  getDb.mockResolvedValue({ ok: true, db: database.db });
  return database.db;
}

/** The profiles of twenty evaluated pairs and of one pair below the threshold. */
async function seedTwentyEvaluatedPairs(db: Database): Promise<void> {
  for (const id of [...TYPES, UNEVALUATED_TYPE]) {
    await insertEventType(db, { id, name: `Type ${id}` });
  }
  for (const source of PLAYERS) {
    await insertPlayer(db, { source });
  }
  for (const source of PLAYERS) {
    for (const eventTypeId of TYPES) {
      await insertProfile(db, { playerId: leaguePlayerId(source), eventTypeId });
    }
  }
  await insertProfile(db, { playerId: leaguePlayerId('p01'), eventTypeId: UNEVALUATED_TYPE });
  await db
    .update(sensitivityProfiles)
    .set({ ...SEVEN_VALID_CASES, meanGap: 0, gapDispersion: 1 })
    .where(
      and(
        eq(sensitivityProfiles.view, 'all_cases'),
        ne(sensitivityProfiles.eventTypeId, UNEVALUATED_TYPE),
      ),
    );
}

/** The text of the paragraph of a region that carries the number, the one in large type. */
function withdrawnCounter(): string | undefined {
  return within(screen.getByRole('region', { name: 'Withdrawn events' })).getByText(/^[\d,]+$/u)
    .textContent;
}

describe('MethodAndLimitsPage', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it('[VUE-09] [CA-VUE-09] [IHM-69] shows the withdrawn-events counter that the ledger holds, with its sentence, under the title', async () => {
    const db = await openDatabase();
    await insertWithdrawnEventCount(db, 1204);

    render(await MethodAndLimitsPage());

    expect(guardScreen).toHaveBeenCalledExactlyOnceWith('/method');
    expect(vi.mocked(guardScreen).mock.invocationCallOrder[0]).toBeLessThan(
      getDb.mock.invocationCallOrder[0] ?? 0,
    );
    expect(screen.getByRole('heading', { level: 1, name: 'Method and limits' })).toBeVisible();
    const withdrawn = screen.getByRole('region', { name: 'Withdrawn events' });
    expect(within(withdrawn).getByText('1,204')).toBeVisible();
    expect(
      within(withdrawn).getByText(
        "Events withdrawn or declined for sensitivity, deleted players' events included; one fact can count more than once.",
      ),
    ).toBeVisible();
  });

  it('[DSN-29] shows no withdrawn event while the counter has no row', async () => {
    await openDatabase();

    render(await MethodAndLimitsPage());

    expect(withdrawnCounter()).toBe('0');
  });

  it('[IHM-69] [DSN-29] shows two more withdrawn events after two withdrawals', async () => {
    const db = await openDatabase();
    await insertWithdrawnEventCount(db, 3);
    const view = render(await MethodAndLimitsPage());
    const countBefore = withdrawnCounter();
    view.unmount();

    await db.transaction(async (tx) => {
      await incrementWithdrawnEventCount(tx, 1);
    });
    await db.transaction(async (tx) => {
      await incrementWithdrawnEventCount(tx, 1);
    });
    render(await MethodAndLimitsPage());

    expect([countBefore, withdrawnCounter()]).toStrictEqual(['3', '5']);
  });

  it('[CA-VUE-09] [CL-VUE-11] [SEN-41] [CL-SEN-20] writes the evaluated pairs and the verdicts chance alone would produce that the profile list reads', async () => {
    const db = await openDatabase();
    await seedTwentyEvaluatedPairs(db);

    render(await MethodAndLimitsPage());

    const caution = screen.getByRole('region', { name: 'Caution notes' });
    expect(within(caution).getByRole('term')).toHaveTextContent('Evaluated pairs');
    expect(within(caution).getByRole('definition')).toHaveTextContent(/^20$/u);
    expect(within(caution).getByText(TWENTY_PAIRS_CHANCE)).toBeVisible();
  });

  it('[CA-VUE-09] [SEN-41] shows no evaluated pair, and none expected by chance, on an installation without a profile', async () => {
    await openDatabase();

    render(await MethodAndLimitsPage());

    const caution = screen.getByRole('region', { name: 'Caution notes' });
    expect(within(caution).getByRole('definition')).toHaveTextContent(/^0$/u);
    expect(
      within(caution).getByText(
        'Verdicts chance alone would produce: about 0.0 at least possible, about 0.0 probable.',
      ),
    ).toBeVisible();
  });

  it('fails the screen, for the error screen to show, on a server without a database', async () => {
    signedIn();
    getDb.mockResolvedValue({ ok: false, error: { kind: 'database-not-configured' } });

    await expect(MethodAndLimitsPage()).rejects.toThrow(
      'The server cannot read the method page: database-not-configured.',
    );
  });

  it('stops at the redirect of the guard, before it reads anything', async () => {
    // The real guard is async: its redirect rejects the promise it returns.
    vi.mocked(guardScreen).mockImplementation(async () => {
      await Promise.resolve();
      redirect('/log-in?next=%2Fmethod');
    });

    await expect(MethodAndLimitsPage()).rejects.toMatchObject({
      digest: 'NEXT_REDIRECT;replace;/log-in?next=%2Fmethod;307;',
    });
    expect(getDb).not.toHaveBeenCalled();
  });
});

import { render, screen } from '@testing-library/react';
import axe from 'axe-core';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { createTestDatabase } from '@/lib/db';
import { recordStop } from '@/lib/detection';
import { withQuota } from '@/lib/quotas';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertArticle,
  insertArticlePart,
  insertCollectionRun,
  insertPlayer,
  insertPressSource,
  leaguePlayerId,
  setOwnerParam,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';
import { assertNoBettingWords } from '@/lib/wording';

import type { Database, DatabaseResult } from '@/lib/db';

const harness = vi.hoisted(() => ({ getDb: vi.fn<() => Promise<DatabaseResult>>() }));
vi.mock(import('@/lib/db'), async (importOriginal) => ({
  ...(await importOriginal()),
  getDb: harness.getDb,
}));

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
// Wednesday 25 November 2026, 10:00 UTC: 11:00 in Paris, before the collection of 16:30.
const AT = toEpochMs(Date.UTC(2026, 10, 25, 10));
const ONE_HOUR_BEFORE = new Date(Date.UTC(2026, 10, 25, 9));

const EMPTY_TITLE = 'No article waiting for classification';
const EMPTY_REASON =
  'The collection puts an article here when it may name a followed player, and the article waits until the model has classified it.';
const LINK = 'Open the classification queue';

/** The section of `lot` on a server whose fakes are `fakes`, loaded afresh. */
async function load({ lot = '2', fakes = 'runtime-cache,language-model' } = {}) {
  vi.resetModules();
  vi.stubEnv('EGOSCOPE_FAKES', fakes);
  vi.stubEnv('EGOSCOPE_LOT', lot);
  vi.stubGlobal(Symbol.for('egoscope.language-model.fake'), undefined);
  vi.stubGlobal(Symbol.for('egoscope.runtime-cache.process-fake'), undefined);
  const { ClassificationSection } = await import('./classification-section');
  return ClassificationSection;
}

async function show(options?: Parameters<typeof load>[0]) {
  const ClassificationSection = await load(options);
  return render(await ClassificationSection());
}

/** The facts of the section, in order: each term with the text of its value. */
function facts(): readonly (readonly [string | null, string | null | undefined])[] {
  const values = screen.queryAllByRole('definition');
  return screen
    .queryAllByRole('term')
    .map((term, index) => [term.textContent, values[index]?.textContent]);
}

describe('ClassificationSection', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let pressSourceId: number;

  beforeEach(async () => {
    onTestFinished(installFakeClock(fixedClock(AT)));
    const database = await createTestDatabase();
    onTestFinished(database.close);
    db = database.db;
    harness.getDb.mockReset().mockResolvedValue({ ok: true, db });
    await insertPlayer(db);
    await insertPlayer(db, { source: 'p02' });
    ({ id: pressSourceId } = await insertPressSource(db));
  }, DATABASE_TEST_TIMEOUT_MS);

  /** An article with a part for each of `sources`, whose classification failed when `failed`. */
  async function article(
    sources: readonly Parameters<typeof leaguePlayerId>[0][],
    { failed = false } = {},
  ): Promise<void> {
    const { id } = await insertArticle(db, { pressSourceId });
    for (const source of sources) {
      await insertArticlePart(db, {
        articleId: id,
        playerId: leaguePlayerId(source),
        overrides: { classificationFailedAt: failed ? ONE_HOUR_BEFORE : null },
      });
    }
  }

  /** A run of the detection that ended one hour before the clock. */
  async function detectionRan(): Promise<void> {
    await insertCollectionRun(db, {
      overrides: { taskKey: 'detection', finishedAt: ONE_HOUR_BEFORE },
    });
  }

  /** The queue stopped by a quota that Workers AI refused, whose day ends at 00:00 UTC. */
  async function stoppedByQuota(): Promise<void> {
    await db.transaction(async (tx) => recordStop(tx, 'limit_reached'));
    const call = { httpRequests: 1, tokens: 0, neurons: 0 };
    const resets = { requestsResetAt: null, tokensResetAt: null };
    const refused = {
      ok: false as const,
      error: { kind: 'quota_refused', retryAfterMs: null },
      call: { ...call, ...resets },
    };
    await withQuota(db, { service: 'workersAi', estimate: {}, priority: false }, async () => {
      await Promise.resolve();
      return refused;
    });
  }

  it('[TRV-46] [DET-11] counts the articles that wait, one of two players once, and those that failed', async () => {
    await article(['p01', 'p02']);
    await article(['p01']);
    await article(['p01'], { failed: true });

    const { container } = await show();

    expect(screen.getByRole('heading', { level: 2, name: 'Classification queue' })).toBeVisible();
    expect(screen.getByText('2 articles waiting for classification, 1 failed.')).toBeVisible();
    expect(screen.queryByText(EMPTY_TITLE)).not.toBeInTheDocument();
    assertNoBettingWords(document.body.textContent);
    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });

  it('[TRV-46] [DET-11] counts one article that waits and none that failed', async () => {
    await article(['p02']);

    await show();

    expect(screen.getByText('1 article waiting for classification, 0 failed.')).toBeVisible();
  });

  it.each([
    { zone: 'Europe/Paris', planned: 'Wed 25 Nov 2026, 16:00' },
    { zone: 'America/New_York', planned: 'Wed 25 Nov 2026, 10:00' },
  ])(
    '[DET-11] [CL-DET-04] [CL-TRV-02] shows the resumption planned six hours after the last run, in the time of $zone',
    async ({ zone, planned }) => {
      await setOwnerParam(db, 'display.timeZone', zone);
      await article(['p01']);
      await detectionRan();

      await show();

      expect(facts()).toStrictEqual([['Planned resumption', planned]]);
    },
  );

  it('[DET-11] [CL-DET-04] says since when the resumption is due while no run of the queue has ended', async () => {
    await setOwnerParam(db, 'display.timeZone', 'Europe/Paris');
    await article(['p01']);

    await show();

    expect(facts()).toStrictEqual([['Planned resumption', 'Due since Wed 25 Nov 2026, 11:00']]);
  });

  it('[DET-11] [CL-DET-04] shows the reset of the quota that stopped the queue, for the providers of this deployment alone', async () => {
    await setOwnerParam(db, 'display.timeZone', 'Europe/Paris');
    await article(['p01']);
    await detectionRan();
    await stoppedByQuota();

    const view = await show();

    // 00:00 UTC, the end of Workers AI's day.
    expect(facts()).toStrictEqual([['Planned resumption', 'Thu 26 Nov 2026, 01:00']]);
    view.unmount();

    // Without a language model the chain is empty: no reset counts, the interval applies.
    await show({ fakes: 'runtime-cache' });

    expect(facts()).toStrictEqual([['Planned resumption', 'Wed 25 Nov 2026, 16:00']]);
  });

  it('[DET-11] [CL-DET-04] plans no resumption while only failed articles remain', async () => {
    await article(['p01'], { failed: true });
    await detectionRan();

    await show();

    expect(screen.getByText('0 articles waiting for classification, 1 failed.')).toBeVisible();
    expect(facts()).toStrictEqual([]);
    expect(screen.queryByText(EMPTY_TITLE)).not.toBeInTheDocument();
  });

  it('[IHM-56] [TRV-46] says why the queue is empty and what fills it', async () => {
    const { container } = await show();

    expect(screen.getByRole('heading', { level: 3, name: EMPTY_TITLE })).toBeVisible();
    expect(screen.getByText(EMPTY_REASON)).toBeVisible();
    expect(screen.queryByText(/waiting for classification,/u)).not.toBeInTheDocument();
    expect(facts()).toStrictEqual([]);
    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });

  it.each([
    { state: 'an article waiting', fill: async () => article(['p01']) },
    { state: 'one failed article alone', fill: async () => article(['p01'], { failed: true }) },
    {
      state: 'an empty queue',
      fill: async () => {
        await Promise.resolve();
      },
    },
  ])('[TRV-46] links to the queue with $state', async ({ fill }) => {
    await fill();

    await show();

    expect(screen.getByRole('link', { name: LINK })).toHaveAttribute('href', '/collection/queue');
  });

  it('[TRV-46] shows nothing at Lot 1 and opens no database', async () => {
    await article(['p01']);
    const ClassificationSection = await load({ lot: '1' });

    await expect(ClassificationSection()).resolves.toBeNull();

    expect(harness.getDb).toHaveBeenCalledTimes(0);
  });
});

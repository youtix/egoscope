import { asc } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished } from 'vitest';

import {
  articles,
  createTestDatabase,
  journalEntries,
  pressSourceDeactivations,
  pressSources,
} from '@/lib/db';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertArticle,
  insertDeactivation,
  insertPressSource,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { setSourceActivation, withdrawSource } from './source-activation';
import { addSource, editSource } from './sources';

import type { Trial } from './source-trial';
import type { NewSource, SourceEdit } from './sources';
import type { PressSourceRow } from './types';
import type { Database } from '@/lib/db';
import type { Result } from '@/lib/result';
import type { FixedClock } from '@/lib/time';

const AT = toEpochMs(Date.UTC(2026, 10, 25, 9, 30));
const HOUR_MS = 3_600_000;
const COURTSIDE = 'https://courtside.example.test/rss.xml';
const BASELINE = 'https://baseline.example.test/nba.xml';

/** A trial that a read of `feedUrl` gave, with one exactly dated item. */
const trialOf = (feedUrl: string): Trial => ({
  feedUrl,
  readAt: AT,
  declaredLanguage: 'en',
  items: [{ title: 'Rookie guard signs an extension', date: '2026-11-24T23:30:00.000Z' }],
});

/** What the owner enters to add the source of `feedUrl`. */
const entered = (feedUrl: string, outletName = 'Courtside Daily'): NewSource => ({
  trial: trialOf(feedUrl),
  outletName,
  language: 'en',
  outletTimeZone: null,
  attested: true,
});

/** The settings of an edit that keeps everything of the source but its version. */
const keeping = (source: PressSourceRow): SourceEdit => ({
  expectedVersion: source.rowVersion,
  outletName: source.outletName,
  language: source.language,
  outletTimeZone: source.outletTimeZone,
  silencePeriodDays: source.silencePeriodDays,
  addressTrial: null,
});

/** Runs `step`, which must succeed, and gives its source. */
async function must<T>(step: Promise<Result<T, Readonly<{ kind: string }>>>): Promise<T> {
  const result = await step;
  if (!result.ok) {
    throw new Error(`The step was refused: ${result.error.kind}.`);
  }
  return result.value;
}

/** The journal entry `messageKey` of the press source `id`. */
const entry = (messageKey: string, id: number) => ({ messageKey, kind: 'press_source', id });

describe(
  'the activation of the press sources that the owner manages',
  { timeout: DATABASE_TEST_TIMEOUT_MS },
  () => {
    let db: Database;
    let clock: FixedClock;

    beforeEach(async () => {
      clock = fixedClock(AT);
      onTestFinished(installFakeClock(clock));
      const database = await createTestDatabase();
      db = database.db;
      onTestFinished(database.close);
    }, DATABASE_TEST_TIMEOUT_MS);

    const add = async (input: NewSource) => db.transaction(async (tx) => addSource(tx, input));
    const edit = async (id: number, change: SourceEdit) =>
      db.transaction(async (tx) => editSource(tx, id, change));
    const activate = async (source: PressSourceRow, isActive: boolean) =>
      db.transaction(async (tx) =>
        setSourceActivation(tx, source.id, {
          active: isActive,
          expectedVersion: source.rowVersion,
        }),
      );
    const withdraw = async (source: PressSourceRow) =>
      db.transaction(async (tx) =>
        withdrawSource(tx, source.id, { expectedVersion: source.rowVersion }),
      );

    const stored = async () => db.select().from(pressSources).orderBy(asc(pressSources.id));
    const periods = async () =>
      db
        .select({
          pressSourceId: pressSourceDeactivations.pressSourceId,
          deactivatedAt: pressSourceDeactivations.deactivatedAt,
          reactivatedAt: pressSourceDeactivations.reactivatedAt,
        })
        .from(pressSourceDeactivations)
        .orderBy(asc(pressSourceDeactivations.id));
    const journaled = async () =>
      db
        .select({
          messageKey: journalEntries.messageKey,
          kind: journalEntries.lot2ObjectKind,
          id: journalEntries.lot2ObjectId,
        })
        .from(journalEntries)
        .orderBy(asc(journalEntries.id));

    describe('deactivating, reactivating and withdrawing', () => {
      it('[COL-10] opens a deactivation period and closes its own at each reactivation, journaling each change', async () => {
        const source = await must(add(entered(COURTSIDE)));
        const other = await must(add(entered(BASELINE, 'Baseline')));
        await activate(other, false);

        const off = await must(activate(source, false));
        clock.advance(HOUR_MS);
        const on = await must(activate(off, true));
        clock.advance(HOUR_MS);
        const offAgain = await must(activate(on, false));

        expect(
          [off, on, offAgain].map((row) => [row.activationStatus, row.rowVersion]),
        ).toStrictEqual([
          ['deactivated', 2],
          ['active', 3],
          ['deactivated', 4],
        ]);
        expect(await periods()).toStrictEqual([
          { pressSourceId: other.id, deactivatedAt: new Date(AT), reactivatedAt: null },
          {
            pressSourceId: source.id,
            deactivatedAt: new Date(AT),
            reactivatedAt: new Date(AT + HOUR_MS),
          },
          {
            pressSourceId: source.id,
            deactivatedAt: new Date(AT + 2 * HOUR_MS),
            reactivatedAt: null,
          },
        ]);
        clock.advance(HOUR_MS);
        await activate(offAgain, true);
        const closed = await periods();
        expect(closed.map((period) => period.reactivatedAt)).toStrictEqual([
          null,
          new Date(AT + HOUR_MS),
          new Date(AT + 3 * HOUR_MS),
        ]);
        const entries = await journaled();
        expect(entries.slice(3)).toStrictEqual([
          entry('press_source_deactivated', source.id),
          entry('press_source_activated', source.id),
          entry('press_source_deactivated', source.id),
          entry('press_source_activated', source.id),
        ]);
      });

      it('[COL-09] reactivates a source at the instant of its deactivation, or after the clock stepped back, each period opening where the last one closed and closing after it opened', async () => {
        const source = await must(add(entered(COURTSIDE)));
        const off = await must(activate(source, false));

        const on = await must(activate(off, true));
        const offAgain = await must(activate(on, false));
        const onAgain = await must(activate(offAgain, true));
        const offThird = await must(activate(onAgain, false));
        clock.advance(-HOUR_MS);
        const onThird = await must(activate(offThird, true));

        const statuses = [on, onAgain, onThird].map((row) => row.activationStatus);
        expect(statuses).toStrictEqual(['active', 'active', 'active']);
        const spans = await periods();
        expect(spans.map((span) => [span.deactivatedAt, span.reactivatedAt])).toStrictEqual([
          [new Date(AT), new Date(AT + 1)],
          [new Date(AT + 1), new Date(AT + 2)],
          [new Date(AT + 2), new Date(AT + 3)],
        ]);
        const toggle = ['press_source_deactivated', 'press_source_activated'];
        const entries = await journaled();
        expect(entries.slice(1)).toStrictEqual(
          [...toggle, ...toggle, ...toggle].map((key) => entry(key, source.id)),
        );
        const other = await must(add(entered(BASELINE, 'Baseline')));
        await must(activate(other, false));
        expect(await periods()).toContainEqual({
          pressSourceId: other.id,
          deactivatedAt: new Date(AT - HOUR_MS),
          reactivatedAt: null,
        });
      });

      it('[COL-09] reactivates a deactivated source that holds no open period', async () => {
        const off = await insertPressSource(db, { overrides: { activationStatus: 'deactivated' } });

        const on = await must(activate(off, true));

        expect([on.activationStatus, on.rowVersion]).toStrictEqual(['active', off.rowVersion + 1]);
        expect(await periods()).toStrictEqual([]);
      });

      it('[COL-10] leaves a source already in the state asked as it is', async () => {
        const source = await must(add(entered(COURTSIDE)));
        expect(await activate(source, true)).toStrictEqual({ ok: true, value: source });

        const off = await must(activate(source, false));
        expect(await activate(off, false)).toStrictEqual({ ok: true, value: off });
        expect(await periods()).toHaveLength(1);
        expect(await journaled()).toHaveLength(2);
      });

      it('[COL-10] refuses to open a second deactivation period', async () => {
        const source = await must(add(entered(COURTSIDE)));
        await insertDeactivation(db, { pressSourceId: source.id });

        expect(await activate(source, false)).toStrictEqual({
          ok: false,
          error: { kind: 'deactivation_open' },
        });
        expect(await stored()).toStrictEqual([source]);
      });

      it('[COL-10] [CL-IHM-18] [CL-IHM-34] judges an activation change on the source gone or withdrawn, then the state asked and an open period, then its version', async () => {
        const source = await must(add(entered(COURTSIDE)));
        const renamed = await must(
          edit(source.id, { ...keeping(source), outletName: 'Courtside Weekly' }),
        );
        await insertDeactivation(db, { pressSourceId: source.id });
        const baseline = await must(add(entered(BASELINE, 'Baseline')));
        await withdraw(baseline);
        const before = { periods: await periods(), entries: await journaled() };

        expect(await activate(source, false)).toStrictEqual({
          ok: false,
          error: { kind: 'deactivation_open' },
        });
        expect(await activate(source, true)).toStrictEqual({ ok: true, value: renamed });
        const withdrawn = { ok: false, error: { kind: 'withdrawn' } };
        expect([await activate(baseline, true), await activate(baseline, false)]).toStrictEqual([
          withdrawn,
          withdrawn,
        ]);
        expect({ periods: await periods(), entries: await journaled() }).toStrictEqual(before);
        expect(await stored()).toMatchObject([renamed, { activationStatus: 'withdrawn' }]);
      });

      it('[COL-10] [CL-IHM-18] refuses an activation change carrying an older version, or of a source that no longer exists', async () => {
        const source = await must(add(entered(COURTSIDE)));
        const renamed = await must(
          edit(source.id, { ...keeping(source), outletName: 'Courtside Weekly' }),
        );

        expect(await activate(source, false)).toStrictEqual({
          ok: false,
          error: { kind: 'changed_elsewhere', current: renamed },
        });
        expect(await activate({ ...renamed, id: renamed.id + 1 }, false)).toStrictEqual({
          ok: false,
          error: { kind: 'no_longer_exists' },
        });
        expect(await periods()).toStrictEqual([]);
      });

      it('[COL-10] [CL-COL-15] withdraws a source for good, keeping its articles with their outlet and link', async () => {
        const source = await must(add(entered(COURTSIDE)));
        const article = await insertArticle(db, { pressSourceId: source.id });
        const off = await must(activate(source, false));
        clock.advance(HOUR_MS);

        const result = await withdraw(off);

        const withdrawn: PressSourceRow = {
          ...off,
          activationStatus: 'withdrawn',
          withdrawnAt: new Date(AT + HOUR_MS),
          rowVersion: 3,
        };
        expect(result).toStrictEqual({ ok: true, value: withdrawn });
        expect(await db.select().from(articles)).toStrictEqual([article]);
        expect(await periods()).toStrictEqual([
          { pressSourceId: source.id, deactivatedAt: new Date(AT), reactivatedAt: null },
        ]);
        const refused = { ok: false, error: { kind: 'withdrawn' } };
        expect([await activate(withdrawn, true), await withdraw(withdrawn)]).toStrictEqual([
          refused,
          refused,
        ]);
        const entries = await journaled();
        expect(entries.slice(1)).toStrictEqual([
          entry('press_source_deactivated', source.id),
          entry('press_source_withdrawn', source.id),
        ]);
      });

      it('[COL-10] [CL-IHM-18] refuses a withdrawal carrying an older version, or of a source that no longer exists', async () => {
        const source = await must(add(entered(COURTSIDE)));
        const renamed = await must(
          edit(source.id, { ...keeping(source), outletName: 'Courtside Weekly' }),
        );

        expect(await withdraw(source)).toStrictEqual({
          ok: false,
          error: { kind: 'changed_elsewhere', current: renamed },
        });
        expect(await withdraw({ ...renamed, id: renamed.id + 1 })).toStrictEqual({
          ok: false,
          error: { kind: 'no_longer_exists' },
        });
        expect(await stored()).toStrictEqual([renamed]);
        const entries = await journaled();
        expect(entries.map(({ messageKey }) => messageKey)).toStrictEqual([
          'press_source_added',
          'press_source_edited',
        ]);
      });
    });
  },
);

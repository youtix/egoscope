import { asc, eq } from 'drizzle-orm';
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

import { addSource, editSource, setSourceActivation, withdrawSource } from './sources';

import type { Trial } from './source-trial';
import type { NewSource, SourceEdit } from './sources';
import type { PressSourceRow } from './types';
import type { Database } from '@/lib/db';
import type { Result } from '@/lib/result';
import type { FixedClock } from '@/lib/time';

const AT = toEpochMs(Date.UTC(2026, 10, 25, 9, 30));
const HOUR_MS = 3_600_000;
const COURTSIDE = 'https://courtside.example.test/rss.xml';
const COURTSIDE_KEY = COURTSIDE;
const BASELINE = 'https://baseline.example.test/nba.xml';
const PROPOSED = 'https://courtside.example.test/feeds/nba.xml';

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

describe('the press sources that the owner manages', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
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

  describe('adding', () => {
    it('[COL-01] finds no source on a fresh installation', async () => {
      expect(await stored()).toStrictEqual([]);
    });

    it('[COL-03] [COL-05] adds a source active and never read, keeps the attestation with its instant and nothing else of the trial', async () => {
      const result = await add({
        ...entered('https://Courtside.Example.TEST:443/rss.xml#latest', '  Courtside Daily '),
        language: 'fr',
        outletTimeZone: 'america/new_york',
      });

      const id = result.ok ? result.value.id : 0;
      const row = {
        id,
        outletName: 'Courtside Daily',
        feedUrl: 'https://Courtside.Example.TEST:443/rss.xml#latest',
        feedUrlKey: COURTSIDE_KEY,
        language: 'fr',
        outletTimeZone: 'America/New_York',
        silencePeriodDays: null,
        publicSportsPressAttestedAt: new Date(AT),
        activationStatus: 'active',
        withdrawnAt: null,
        healthStatus: 'never_read',
        healthStatusChangedAt: new Date(AT),
        firstSuccessfulReadAt: null,
        lastSuccessfulReadAt: null,
        lastNewArticleAt: null,
        consecutiveFailedRuns: 0,
        failureStreakStartedAt: null,
        proposedFeedUrl: null,
        rowVersion: 1,
      };
      expect(result).toStrictEqual({ ok: true, value: row });
      expect(await stored()).toStrictEqual([row]);
      expect(await db.select().from(articles)).toStrictEqual([]);
      expect(await journaled()).toStrictEqual([entry('press_source_added', id)]);
    });

    it.each<[string, Partial<NewSource>, readonly string[]]>([
      ['no attestation', { attested: false }, ['attestation']],
      ['another language', { language: 'de' }, ['language']],
      ['a language in capitals', { language: 'EN' }, ['language']],
      ['a blank outlet name', { outletName: ' \t ' }, ['outletName']],
      ['an outlet name of a next-line character', { outletName: '\u{85}' }, ['outletName']],
      ['an outlet name holding a null character', { outletName: 'Court\u{0}side' }, ['outletName']],
      ['an unknown outlet zone', { outletTimeZone: 'Mars/Olympus' }, ['outletTimeZone']],
      [
        'every field wrong',
        { outletName: '', language: 'es', outletTimeZone: 'Nowhere', attested: false },
        ['outletName', 'language', 'outletTimeZone', 'attestation'],
      ],
    ])('[COL-03] [COL-05] refuses a source with %s', async (_, wrong, fields) => {
      expect(await add({ ...entered(COURTSIDE), ...wrong })).toStrictEqual({
        ok: false,
        error: { kind: 'invalid_fields', fields },
      });
      expect(await stored()).toStrictEqual([]);
      expect(await journaled()).toStrictEqual([]);
    });

    it.each<[string, unknown]>([
      ['no trial', null],
      [
        'a trial whose address carries a credential',
        trialOf('https://reader:pw@courtside.example.test/rss.xml'),
      ],
    ])('[COL-02] [DSN-02] refuses a source added with %s', async (_, trial) => {
      expect(await add({ ...entered(COURTSIDE), trial })).toStrictEqual({
        ok: false,
        error: { kind: 'invalid_trial' },
      });
      expect(await stored()).toStrictEqual([]);
    });

    it('[COL-07] [CA-COL-04] refuses an address whose comparison key is that of an active or a deactivated source, naming it', async () => {
      const first = await must(add(entered(COURTSIDE)));
      const sameKey = 'https://COURTSIDE.example.test:443/rss.xml?utm_source=nba#top';
      const refusal = {
        ok: false,
        error: {
          kind: 'already_registered',
          source: { id: first.id, outletName: 'Courtside Daily' },
        },
      };

      expect(await add(entered(sameKey, 'Courtside again'))).toStrictEqual(refusal);
      await activate(first, false);
      expect(await add(entered(sameKey, 'Courtside again'))).toStrictEqual(refusal);
      const rows = await stored();
      expect(rows.map((source) => source.id)).toStrictEqual([first.id]);
    });

    it('[COL-07] adds a source of the same outlet at another address', async () => {
      await must(add(entered(COURTSIDE)));

      expect(await add(entered(PROPOSED, 'Courtside NBA'))).toMatchObject({
        ok: true,
        value: { feedUrlKey: PROPOSED, outletName: 'Courtside NBA' },
      });
    });

    it('[COL-10] [COL-07] registers the address of a withdrawn source again as a new source', async () => {
      const first = await must(add(entered(COURTSIDE)));
      await withdraw(first);

      const again = await must(add(entered(COURTSIDE, 'Courtside reborn')));

      expect(again.id).not.toBe(first.id);
      const rows = await stored();
      expect(rows.map((source) => [source.id, source.activationStatus])).toStrictEqual([
        [first.id, 'withdrawn'],
        [again.id, 'active'],
      ]);
    });
  });

  describe('editing', () => {
    it('[COL-08] changes the name, language, outlet zone and silence period, keeping the address, its proposal and the articles', async () => {
      const source = await must(add(entered(COURTSIDE)));
      await db
        .update(pressSources)
        .set({ proposedFeedUrl: PROPOSED })
        .where(eq(pressSources.id, source.id));
      const article = await insertArticle(db, { pressSourceId: source.id });

      const result = await edit(source.id, {
        ...keeping(source),
        outletName: ' Courtside Weekly ',
        language: 'fr',
        outletTimeZone: 'Europe/Paris',
        silencePeriodDays: 7,
      });

      const row = {
        ...source,
        outletName: 'Courtside Weekly',
        language: 'fr',
        outletTimeZone: 'Europe/Paris',
        silencePeriodDays: 7,
        proposedFeedUrl: PROPOSED,
        rowVersion: 2,
      };
      expect(result).toStrictEqual({ ok: true, value: row });
      expect(await stored()).toStrictEqual([row]);
      expect(await db.select().from(articles)).toStrictEqual([article]);
      expect(await journaled()).toStrictEqual([
        entry('press_source_added', source.id),
        entry('press_source_edited', source.id),
      ]);
    });

    it('[COL-08] [CL-COL-19] moves a source to a new address only with its trial, and clears the proposed address', async () => {
      const source = await must(add(entered(COURTSIDE)));
      await db
        .update(pressSources)
        .set({ proposedFeedUrl: PROPOSED })
        .where(eq(pressSources.id, source.id));

      const result = await edit(source.id, {
        ...keeping(source),
        addressTrial: trialOf(`${PROPOSED}#nba`),
      });

      expect(result).toStrictEqual({
        ok: true,
        value: { ...source, feedUrl: `${PROPOSED}#nba`, feedUrlKey: PROPOSED, rowVersion: 2 },
      });
    });

    it('[COL-08] [COL-07] refuses the address of another source, and accepts its own in another spelling and a withdrawn one', async () => {
      const courtside = await must(add(entered(COURTSIDE)));
      const baseline = await must(add(entered(BASELINE, 'Baseline')));
      const gone = await must(add(entered(PROPOSED, 'Gone')));
      await withdraw(gone);

      expect(
        await edit(baseline.id, { ...keeping(baseline), addressTrial: trialOf(COURTSIDE) }),
      ).toStrictEqual({
        ok: false,
        error: {
          kind: 'already_registered',
          source: { id: courtside.id, outletName: 'Courtside Daily' },
        },
      });
      const respelled = await must(
        edit(baseline.id, { ...keeping(baseline), addressTrial: trialOf(`${BASELINE}#top`) }),
      );
      expect(respelled.feedUrl).toBe(`${BASELINE}#top`);
      const moved = await must(
        edit(baseline.id, { ...keeping(respelled), addressTrial: trialOf(PROPOSED) }),
      );
      expect([moved.feedUrl, moved.rowVersion]).toStrictEqual([PROPOSED, 3]);
    });

    it('[COL-08] [CL-IHM-18] refuses a save carrying an older version as changed elsewhere, with the source as it stands', async () => {
      const source = await must(add(entered(COURTSIDE)));
      const saved = await must(
        edit(source.id, { ...keeping(source), outletName: 'Courtside Weekly' }),
      );

      expect(
        await edit(source.id, { ...keeping(source), outletName: 'Courtside Monthly' }),
      ).toStrictEqual({
        ok: false,
        error: { kind: 'changed_elsewhere', current: saved },
      });
      expect(await stored()).toStrictEqual([saved]);
      const entries = await journaled();
      expect(entries.map(({ messageKey }) => messageKey)).toStrictEqual([
        'press_source_added',
        'press_source_edited',
      ]);
    });

    it('[COL-08] [COL-10] edits neither a source that no longer exists nor a withdrawn one', async () => {
      const source = await must(add(entered(COURTSIDE)));
      await withdraw(source);

      expect(await edit(source.id + 1, keeping(source))).toStrictEqual({
        ok: false,
        error: { kind: 'no_longer_exists' },
      });
      expect(await edit(source.id, keeping(source))).toStrictEqual({
        ok: false,
        error: { kind: 'withdrawn' },
      });
    });

    it.each([0, 31, 2.5])('[COL-08] refuses a silence period of %s days', async (days) => {
      const source = await must(add(entered(COURTSIDE)));

      expect(await edit(source.id, { ...keeping(source), silencePeriodDays: days })).toStrictEqual({
        ok: false,
        error: { kind: 'invalid_fields', fields: ['silencePeriodDays'] },
      });
    });

    it('[COL-08] takes a silence period of 1 to 30 days, and none for the default', async () => {
      const source = await must(add(entered(COURTSIDE)));
      const shortest = await must(edit(source.id, { ...keeping(source), silencePeriodDays: 1 }));
      const longest = await must(edit(source.id, { ...keeping(shortest), silencePeriodDays: 30 }));
      const reset = await must(edit(source.id, { ...keeping(longest), silencePeriodDays: null }));

      expect([shortest, longest, reset].map((row) => row.silencePeriodDays)).toStrictEqual([
        1,
        30,
        null,
      ]);
    });

    it('[COL-08] refuses a new address whose trial is not one a trial read gives', async () => {
      const source = await must(add(entered(COURTSIDE)));

      expect(
        await edit(source.id, { ...keeping(source), addressTrial: { feedUrl: PROPOSED } }),
      ).toStrictEqual({
        ok: false,
        error: { kind: 'invalid_trial' },
      });
    });
  });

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
});

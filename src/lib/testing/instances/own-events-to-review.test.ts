import { asc, eq, inArray } from 'drizzle-orm';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { createTestDatabase, events, eventTypes, typeSheetVersions } from '@/lib/db';
import { processRecalculationJobs, requestFullRecalculation } from '@/lib/sensitivity';
import { eventsToReview, resolveTypeId } from '@/lib/taxonomy';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { DATABASE_TEST_TIMEOUT_MS } from '../timeouts';
import { ownEventsToReview } from './own-events-to-review';

import type { Database } from '@/lib/db';
import type { StatsSourceAccess } from '@/lib/stats-source';

// The recalculation reads the statistics source: the fake, as on the hermetic server.
vi.mock(import('@/lib/stats-source'), async (importOriginal) => {
  const original = await importOriginal();
  const access = (): StatsSourceAccess => ({ ok: true, source: original.fakeStatsSource() });
  return { ...original, statsSource: vi.fn(access) };
});

const AT = toEpochMs(Date.UTC(2026, 10, 20, 8));
// The keys of two instances, as two tests would have them.
const A = '188785e9f1';
const B = 'd97933a0b4';
const NARROWED = `own-narrowed-${A}`;
const SPLIT = `own-split-${A}`;
// An hour after AT, the end of the recalculation's budget.
const LATER = toEpochMs(AT + 3_600_000);
const AN_ID: unknown = expect.any(Number);
const A_UUID: unknown = expect.any(String);

/** A database of the test's own at a fixed instant. */
async function openDatabase(): Promise<Database> {
  onTestFinished(installFakeClock(fixedClock(AT)));
  const database = await createTestDatabase();
  onTestFinished(database.close);
  return database.db;
}

/** The status, version in force, withdrawal kind and parent of each type of `ids`, by id. */
async function typeRows(db: Database, ids: readonly string[]) {
  return db
    .select({
      id: eventTypes.id,
      status: eventTypes.status,
      version: eventTypes.currentVersionNumber,
      withdrawal: eventTypes.withdrawalReasonKind,
      splitFrom: eventTypes.splitFromTypeId,
      calendar: eventTypes.calendarDerivation,
    })
    .from(eventTypes)
    .where(inArray(eventTypes.id, ids))
    .orderBy(asc(eventTypes.id));
}

describe(
  'the per-caller scenario of the events to review',
  { timeout: DATABASE_TEST_TIMEOUT_MS },
  () => {
    it('[TAX-25] [TAX-29] [CL-TAX-20] writes a narrowed type, a split type with its two types and a target, none calendar-derived', async () => {
      const db = await openDatabase();

      const written = await ownEventsToReview.write(db, A);

      expect(written).toStrictEqual({
        player: { id: A_UUID, name: `Ilario Venkman ${A}`, status: 'paused' },
        narrowed: {
          id: NARROWED,
          name: `Narrowed storm ${A}`,
          events: [1, 2, 3].map((n) => ({
            id: AN_ID,
            description: `Event ${String(n)} of Narrowed storm ${A}, to review.`,
          })),
        },
        split: {
          id: SPLIT,
          name: `Split storm ${A}`,
          events: [4, 5].map((n) => ({
            id: AN_ID,
            description: `Event ${String(n)} of Split storm ${A}, to review.`,
          })),
          into: [
            { id: `own-split-local-${A}`, name: `Local storm ${A}` },
            { id: `own-split-national-${A}`, name: `National storm ${A}` },
          ],
        },
        target: { id: `own-target-${A}`, name: `Target storm ${A}` },
      });
      await expect(
        typeRows(db, [
          NARROWED,
          SPLIT,
          ...written.split.into.map(({ id }) => id),
          written.target.id,
        ]),
      ).resolves.toStrictEqual([
        {
          id: NARROWED,
          status: 'validated',
          version: 2,
          withdrawal: null,
          splitFrom: null,
          calendar: null,
        },
        {
          id: SPLIT,
          status: 'withdrawn',
          version: 1,
          withdrawal: 'split_into',
          splitFrom: null,
          calendar: null,
        },
        {
          id: `own-split-local-${A}`,
          status: 'validated',
          version: 1,
          withdrawal: null,
          splitFrom: SPLIT,
          calendar: null,
        },
        {
          id: `own-split-national-${A}`,
          status: 'validated',
          version: 1,
          withdrawal: null,
          splitFrom: SPLIT,
          calendar: null,
        },
        {
          id: `own-target-${A}`,
          status: 'validated',
          version: 1,
          withdrawal: null,
          splitFrom: null,
          calendar: null,
        },
      ]);
      await expect(
        db
          .select({
            number: typeSheetVersions.versionNumber,
            scope: typeSheetVersions.substantiveScope,
          })
          .from(typeSheetVersions)
          .where(eq(typeSheetVersions.eventTypeId, NARROWED))
          .orderBy(asc(typeSheetVersions.versionNumber)),
      ).resolves.toStrictEqual([
        { number: 1, scope: null },
        { number: 2, scope: 'narrows' },
      ]);
    });

    it('[TAX-25] [TAX-29] [CL-TAX-22] lists three events to requalify under version 1 and two to distribute among the two types of the split', async () => {
      const db = await openDatabase();
      const written = await ownEventsToReview.write(db, A);

      const narrowed = await eventsToReview(db, NARROWED);
      const split = await eventsToReview(db, SPLIT);

      expect(
        narrowed.map(({ eventId, mark, version, player }) => ({ eventId, mark, version, player })),
      ).toStrictEqual(
        written.narrowed.events.map(({ id }) => ({
          eventId: id,
          mark: 'to_requalify',
          version: { typeId: NARROWED, versionNumber: 1 },
          player: { id: written.player.id, displayName: written.player.name },
        })),
      );
      expect(split.map(({ eventId, mark }) => ({ eventId, mark }))).toStrictEqual(
        written.split.events.map(({ id }) => ({ eventId: id, mark: 'to_distribute' })),
      );
      await expect(resolveTypeId(db, SPLIT)).resolves.toStrictEqual({
        kind: 'split',
        typeId: SPLIT,
        into: written.split.into,
      });
    });

    it('[CL-IHM-18] leaves its events as a recalculation finds them, so that no choice of the journey meets a version that the run moved', async () => {
      const db = await openDatabase();
      const written = await ownEventsToReview.write(db, A);
      const ids = [...written.narrowed.events, ...written.split.events].map(({ id }) => id);
      const stored = async () =>
        db
          .select({
            id: events.id,
            version: events.rowVersion,
            caseId: events.caseId,
            precedence: events.precedence,
          })
          .from(events)
          .where(inArray(events.id, ids))
          .orderBy(asc(events.id));
      const before = await stored();

      await db.transaction(async (tx) => requestFullRecalculation(tx, 'recalculation'));
      await processRecalculationJobs({ db, budget: { endsAt: LATER } }, []);

      await expect(stored()).resolves.toStrictEqual(before);
    });

    it('knows an instance it wrote, and writes another under another key beside it', async () => {
      const db = await openDatabase();
      await ownEventsToReview.write(db, A);

      await expect(ownEventsToReview.exists(db, A)).resolves.toBe(true);
      await expect(ownEventsToReview.exists(db, B)).resolves.toBe(false);
      const second = await ownEventsToReview.write(db, B);

      expect(second.narrowed.id).toBe(`own-narrowed-${B}`);
      await expect(eventsToReview(db, NARROWED)).resolves.toHaveLength(3);
      await expect(eventsToReview(db, `own-narrowed-${B}`)).resolves.toHaveLength(3);
    });
  },
);

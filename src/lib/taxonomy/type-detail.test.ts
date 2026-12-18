import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import {
  createTestDatabase,
  eventTypeStatusChanges,
  typeIllustrationSources,
  typeOccurrences,
  typeSheetChanges,
  typeSheetVersions,
} from '@/lib/db';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertDetectedEvent,
  insertEventType,
  insertHistoricalEvent,
  insertImport,
  insertPlayer,
  insertRequest,
  MEDIA_STORM,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs, toIsoDate } from '@/lib/time';

import { sheetContent } from './queries';
import { requalifyEvent } from './review-events';
import {
  broadeningVersions,
  eventsToReview,
  getType,
  sheetHistory,
  versionCounters,
} from './type-detail';

import type { Database } from '@/lib/db';
import type { DateOrInstant } from '@/lib/events';
import type { EventTypeRow } from '@/lib/testing';

const START = toEpochMs(Date.UTC(2026, 10, 25, 9, 0));
const HOUR = 3_600_000;
const hourOf = (n: number) => new Date(START + n * HOUR);
const NARROWED = 'Three outlets or more write about the player within one day.';
const HISTORICAL_DESCRIPTION = 'Fined after a public argument with the referee.';
const DISTRIBUTED_DESCRIPTION = 'Left the bench after a dispute with the coach.';
// The version of an event that a save moved twice.
const MOVED_ROW_VERSION = 3;

/** The proposal that the illustration sources belong to. */
const proposeTattooReveal = async (db: Database) =>
  insertEventType(db, { id: 'tattoo-reveal', name: 'Tattoo reveal', status: 'proposed' });

/** The row of the source at `position` of the proposal, with its outlet and title. */
const storedSource = (position: number, url: string) => ({
  eventTypeId: 'tattoo-reveal',
  position,
  url,
  outlet: 'Courtside Daily',
  title: `Article ${String(position)}`,
  publicationDateOn: '2026-11-20',
});

/** The source as the page shows it, with its `publicationDate`. */
const shownSource = (position: number, url: string, publicationDate: DateOrInstant) => ({
  url,
  outlet: 'Courtside Daily',
  title: `Article ${String(position)}`,
  publicationDate,
});

// A publication date without a time, and one with it.
const PUBLISHED_ON = toIsoDate('2026-11-20');
const DATED: DateOrInstant = { on: PUBLISHED_ON, at: null };

/**
 * Records every statement that `db` sends from now on, as the query logger of its session
 * receives them.
 */
function recordStatements(db: Database, statements: string[]): void {
  Object.assign(db._.session, {
    logger: {
      logQuery: (query: string) => {
        statements.push(query);
      },
    },
  });
}

/** A later version of the sheet of `typeId`, broadening or narrowing it (TAX-24). */
const changed = (typeId: string, versionNumber: number, isBroadening: boolean) => ({
  eventTypeId: typeId,
  versionNumber,
  kind: 'substantive_change' as const,
  substantiveScope: isBroadening ? ('broadens' as const) : ('narrows' as const),
  isBroadening,
  content: { name: typeId },
});

describe('the reads of one type', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let mediaStorm: EventTypeRow;

  beforeEach(async () => {
    const database = await createTestDatabase();
    db = database.db;
    const restoreClock = installFakeClock(fixedClock(START));
    mediaStorm = await insertEventType(db, { createdAt: hourOf(0) });
    return async () => {
      restoreClock();
      await database.close();
    };
  }, DATABASE_TEST_TIMEOUT_MS);

  describe('getType', () => {
    it('[TAX-10] [TAX-13] gives the sheet, the state, the reasons, the marks and the dated transitions', async () => {
      await insertEventType(db, {
        id: 'tattoo-reveal',
        name: 'Tattoo reveal',
        status: 'rejected',
        origin: 'exploration',
        rejectionReason: 'not_datable',
        rejectionComment: 'No outlet dates it.',
        createdAt: hourOf(1),
      });
      await db.insert(eventTypeStatusChanges).values([
        {
          eventTypeId: 'tattoo-reveal',
          changedAt: hourOf(3),
          fromStatus: 'proposed',
          toStatus: 'rejected',
        },
        {
          eventTypeId: 'tattoo-reveal',
          changedAt: hourOf(2),
          fromStatus: 'rejected',
          toStatus: 'proposed',
        },
      ]);

      expect(await getType(db, 'tattoo-reveal')).toStrictEqual({
        id: 'tattoo-reveal',
        status: 'rejected',
        origin: 'exploration',
        createdAt: toEpochMs(hourOf(1).getTime()),
        sheet: { ...sheetContent(mediaStorm), name: 'Tattoo reveal' },
        currentVersionNumber: null,
        calendarDerivation: null,
        switchedOffCriterion: null,
        rejectionReason: 'not_datable',
        rejectionComment: 'No outlet dates it.',
        withdrawalReasonKind: null,
        withdrawalReason: null,
        noFitReason: null,
        rowVersion: 1,
        mergedInto: null,
        mergedFrom: [],
        splitFrom: null,
        splitInto: [],
        transitions: [
          { at: toEpochMs(hourOf(2).getTime()), from: 'rejected', to: 'proposed' },
          { at: toEpochMs(hourOf(3).getTime()), from: 'proposed', to: 'rejected' },
        ],
        occurrenceCount: 0,
        illustrationSources: [],
      });
    });

    it('[TAX-03] [CL-TAX-16] gives a proposal its sources by position then identity, a time with its offset, an absent outlet and title as null', async () => {
      await proposeTattooReveal(db);
      await db.insert(typeIllustrationSources).values([
        {
          ...storedSource(2, 'https://press.example/second'),
          publicationAt: hourOf(5),
          publicationOffsetMinutes: -300,
        },
        storedSource(1, 'https://press.example/first-b'),
        { ...storedSource(3, 'https://press.example/third'), outlet: null, title: null },
        storedSource(1, 'https://press.example/first-a'),
      ]);
      // Rewriting the first row moves it to the end of the table's storage, so that only the
      // identity, and not the storage order, keeps it before the second.
      await db
        .update(typeIllustrationSources)
        .set({ outlet: 'Courtside Daily' })
        .where(eq(typeIllustrationSources.url, 'https://press.example/first-b'));
      const timed: DateOrInstant = {
        on: PUBLISHED_ON,
        at: toEpochMs(hourOf(5).getTime()),
        offsetMinutes: -300,
      };

      const detail = await getType(db, 'tattoo-reveal');

      expect(detail?.illustrationSources).toStrictEqual([
        shownSource(1, 'https://press.example/first-b', DATED),
        shownSource(1, 'https://press.example/first-a', DATED),
        shownSource(2, 'https://press.example/second', timed),
        { ...shownSource(3, 'https://press.example/third', DATED), outlet: null, title: null },
      ]);
    });

    it('[TAX-03] [CL-TAX-16] gives no source to a type that is not a proposal, whatever rows it holds', async () => {
      await insertEventType(db, {
        id: 'tattoo-reveal',
        name: 'Tattoo reveal',
        status: 'rejected',
        rejectionReason: 'not_datable',
      });
      await insertEventType(db, {
        id: 'trade-request',
        name: 'Trade request',
        status: 'withdrawn',
        withdrawalReasonKind: 'entered',
        withdrawalReason: 'Too rare to measure.',
      });
      const typeIds = [MEDIA_STORM, 'tattoo-reveal', 'trade-request'];
      await db.insert(typeIllustrationSources).values(
        typeIds.map((eventTypeId) => ({
          ...storedSource(1, 'https://press.example/stale'),
          eventTypeId,
        })),
      );

      const details = await Promise.all(typeIds.map(async (typeId) => getType(db, typeId)));

      expect(details).toMatchObject([
        { status: 'validated', illustrationSources: [] },
        { status: 'rejected', illustrationSources: [] },
        { status: 'withdrawn', illustrationSources: [] },
      ]);
    });

    it('[TAX-03] reads the sources of a proposal in one more statement than the page of a validated type', async () => {
      await proposeTattooReveal(db);
      const proposal: string[] = [];
      const validated: string[] = [];

      recordStatements(db, proposal);
      await getType(db, 'tattoo-reveal');
      recordStatements(db, validated);
      await getType(db, MEDIA_STORM);

      expect(proposal).toHaveLength(validated.length + 1);
      expect(proposal.at(-1)).toMatch(/from "type_illustration_sources"/);
    });

    it('[TAX-18] counts the occurrences of the type, its originating one and those of other types not counted', async () => {
      const { id: playerId } = await insertPlayer(db);
      const other = await insertEventType(db, { id: 'trade-rumor', name: 'Trade rumor' });
      const article = {
        playerId,
        articleUrl: 'https://example.test/articles/1',
        articlePublishedAt: hourOf(1),
        articlePublicationPrecision: 'exact',
      } as const;
      await db.insert(typeOccurrences).values([
        { ...article, eventTypeId: MEDIA_STORM, isOriginatingFact: true },
        { ...article, eventTypeId: MEDIA_STORM },
        { ...article, eventTypeId: MEDIA_STORM },
        { ...article, eventTypeId: other.id },
      ]);

      expect(await getType(db, MEDIA_STORM)).toMatchObject({ occurrenceCount: 2 });
      expect(await getType(db, other.id)).toMatchObject({ occurrenceCount: 1 });
    });

    it('[TAX-27] [TAX-29] gives the links of merges and splits both ways', async () => {
      const withdrawn = { status: 'withdrawn', name: 'Linked', createdAt: hourOf(1) } as const;
      await insertEventType(db, {
        ...withdrawn,
        id: 'public-feud',
        withdrawalReasonKind: 'merged_into',
        mergedIntoTypeId: MEDIA_STORM,
      });
      await insertEventType(db, {
        ...withdrawn,
        id: 'coaching-change',
        name: 'Coaching change',
        withdrawalReasonKind: 'split_into',
      });
      await insertEventType(db, {
        id: 'coach-fired',
        name: 'Coach fired',
        splitFromTypeId: 'coaching-change',
        createdAt: hourOf(2),
      });

      expect(await getType(db, MEDIA_STORM)).toMatchObject({
        mergedInto: null,
        mergedFrom: [{ id: 'public-feud', name: 'Linked' }],
      });
      expect(await getType(db, 'public-feud')).toMatchObject({
        withdrawalReasonKind: 'merged_into',
        mergedInto: { id: MEDIA_STORM, name: 'Media storm' },
      });
      expect(await getType(db, 'coaching-change')).toMatchObject({
        splitInto: [{ id: 'coach-fired', name: 'Coach fired' }],
      });
      expect(await getType(db, 'coach-fired')).toMatchObject({
        splitFrom: { id: 'coaching-change', name: 'Coaching change' },
      });
    });

    it('gives no type for an identifier that names none', async () => {
      expect(await getType(db, 'courtside-proposal')).toBeNull();
    });
  });

  describe('versionCounters and sheetHistory', () => {
    it('[TAX-26] gives each version its date, kind, scope, reason and the four counts that stay visible', async () => {
      await db.insert(typeSheetVersions).values({
        eventTypeId: MEDIA_STORM,
        versionNumber: 2,
        createdAt: hourOf(5),
        kind: 'substantive_change',
        substantiveScope: 'narrows',
        reason: 'One day is enough.',
        content: sheetContent(mediaStorm),
        requalifiedConformingCount: 7,
        reassignedCount: 1,
        erasedCount: 2,
        supplementaryRequestsProposedCount: 3,
      });

      const [first, second] = await versionCounters(db, MEDIA_STORM);

      expect(first).toMatchObject({ versionNumber: 1, kind: 'validation', erasedCount: 0 });
      expect(second).toStrictEqual({
        versionNumber: 2,
        createdAt: toEpochMs(hourOf(5).getTime()),
        kind: 'substantive_change',
        substantiveScope: 'narrows',
        mergeCoversUnion: null,
        isBroadening: false,
        reason: 'One day is enough.',
        requalifiedConformingCount: 7,
        reassignedCount: 1,
        erasedCount: 2,
        supplementaryRequestsProposedCount: 3,
      });
    });

    it('[TAX-21] gives every history entry, oldest first, with its date, qualification, reason and contents before and after', async () => {
      const before = { ...sheetContent(mediaStorm), switchedOffCriterion: null };
      const after = { ...before, inclusionCriteria: NARROWED };
      const switched = { ...after, switchedOffCriterion: 'co_occurring' };
      const [switchRow, substantiveRow] = await db
        .insert(typeSheetChanges)
        .values([
          {
            eventTypeId: MEDIA_STORM,
            changedAt: hourOf(6),
            changeKind: 'criterion_switch',
            contentBefore: after,
            contentAfter: switched,
          },
          {
            eventTypeId: MEDIA_STORM,
            changedAt: hourOf(5),
            changeKind: 'substantive',
            substantiveScope: 'narrows',
            reason: 'One day is enough.',
            contentBefore: before,
            contentAfter: after,
            resultingVersionNumber: 2,
          },
        ])
        .returning({ id: typeSheetChanges.id });

      expect(await sheetHistory(db, MEDIA_STORM)).toStrictEqual([
        {
          id: substantiveRow?.id,
          changedAt: toEpochMs(hourOf(5).getTime()),
          changeKind: 'substantive',
          substantiveScope: 'narrows',
          reason: 'One day is enough.',
          before,
          after,
          resultingVersionNumber: 2,
        },
        {
          id: switchRow?.id,
          changedAt: toEpochMs(hourOf(6).getTime()),
          changeKind: 'criterion_switch',
          substantiveScope: null,
          reason: null,
          before: after,
          after: switched,
          resultingVersionNumber: null,
        },
      ]);
    });

    it('refuses a stored history content that is not a sheet, a bug', async () => {
      await db.insert(typeSheetChanges).values({
        eventTypeId: MEDIA_STORM,
        changeKind: 'formal',
        contentBefore: { name: 'Media storm' },
        contentAfter: { name: 'Media storm' },
      });

      await expect(sheetHistory(db, MEDIA_STORM)).rejects.toThrow(/expected boolean/u);
    });
  });

  describe('broadeningVersions', () => {
    it('[TAX-24] [CL-BKT-05] gives each listed type its broadening versions in ascending order, and none to another type', async () => {
      await insertEventType(db, { id: 'public-feud', name: 'Public feud' });
      await insertEventType(db, { id: 'press-feud', name: 'Press feud' });
      await insertEventType(db, { id: 'scoring-slump', name: 'Scoring slump' });
      await db
        .insert(typeSheetVersions)
        .values([
          changed(MEDIA_STORM, 4, true),
          changed('public-feud', 2, true),
          changed(MEDIA_STORM, 2, true),
          changed('press-feud', 2, false),
          changed(MEDIA_STORM, 3, false),
          changed('scoring-slump', 2, true),
        ]);

      const versions = await broadeningVersions(db, [MEDIA_STORM, 'public-feud', 'press-feud']);

      expect(versions).toStrictEqual(
        new Map([
          [MEDIA_STORM, [2, 4]],
          ['public-feud', [2]],
        ]),
      );
    });

    it('[TAX-24] gives no entry for an empty list', async () => {
      await db.insert(typeSheetVersions).values(changed(MEDIA_STORM, 2, true));

      await expect(broadeningVersions(db, [])).resolves.toStrictEqual(new Map());
    });
  });

  describe('eventsToReview', () => {
    it('[TAX-25] [TAX-29] lists the events to requalify or distribute with their player, reference date, description, row version and sheet version', async () => {
      const player = await insertPlayer(db);
      await insertEventType(db, {
        id: 'coaching-change',
        name: 'Coaching change',
        status: 'withdrawn',
        withdrawalReasonKind: 'split_into',
      });
      const request = await insertRequest(db, { playerId: player.id });
      const imported = await insertImport(db, { request });
      const historical = await insertHistoricalEvent(db, {
        playerId: player.id,
        originImportId: imported.id,
        overrides: {
          typeLinkMark: 'to_requalify',
          description: HISTORICAL_DESCRIPTION,
          rowVersion: MOVED_ROW_VERSION,
        },
      });
      const toDistribute = await insertDetectedEvent(db, {
        playerId: player.id,
        overrides: {
          eventTypeId: 'coaching-change',
          sheetEventTypeId: 'coaching-change',
          typeLinkMark: 'to_distribute',
          description: DISTRIBUTED_DESCRIPTION,
        },
      });
      await insertDetectedEvent(db, { playerId: player.id });
      const playerRef = { id: player.id, displayName: player.displayName };
      const distributed = {
        eventId: toDistribute.id,
        mark: 'to_distribute',
        typeId: 'coaching-change',
        player: playerRef,
        referenceDateOn: null,
        referenceAt: START,
        description: DISTRIBUTED_DESCRIPTION,
        rowVersion: 1,
        version: { typeId: 'coaching-change', versionNumber: 1 },
      };

      expect(await eventsToReview(db)).toStrictEqual([
        distributed,
        {
          eventId: historical.id,
          mark: 'to_requalify',
          typeId: MEDIA_STORM,
          player: playerRef,
          referenceDateOn: '2024-11-20',
          referenceAt: null,
          description: HISTORICAL_DESCRIPTION,
          rowVersion: MOVED_ROW_VERSION,
          version: { typeId: MEDIA_STORM, versionNumber: 1 },
        },
      ]);
      expect(await eventsToReview(db, 'coaching-change')).toStrictEqual([distributed]);
      expect(await eventsToReview(db, 'birthday')).toStrictEqual([]);
    });

    it('[TAX-25] [CL-IHM-18] gives the row version that the requalification takes as the version shown', async () => {
      const { id: playerId } = await insertPlayer(db);
      const event = await insertDetectedEvent(db, {
        playerId,
        overrides: { typeLinkMark: 'to_requalify', rowVersion: MOVED_ROW_VERSION },
      });
      const [shown] = await eventsToReview(db);
      const settle = async (expectedVersion: number) =>
        db.transaction(async (tx) =>
          requalifyEvent(tx, event.id, { expectedVersion, choice: { kind: 'conforms' } }),
        );

      expect(shown?.rowVersion).toBe(MOVED_ROW_VERSION);
      expect(await settle(MOVED_ROW_VERSION - 1)).toMatchObject({
        ok: false,
        error: { kind: 'changed_elsewhere' },
      });
      expect(await settle(shown?.rowVersion ?? 0)).toMatchObject({ ok: true });
    });
  });
});

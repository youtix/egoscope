import { count } from 'drizzle-orm';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import {
  articleAttachments,
  articles,
  createTestDatabase,
  dedupTraces,
  events,
  tallyExits,
  withdrawalFingerprints,
} from '@/lib/db';
import { withdrawnEventCount } from '@/lib/events';
import { ok } from '@/lib/result';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertArticle,
  insertArticleAttachment,
  insertArticlePart,
  insertClassificationFact,
  insertClassificationResult,
  insertDetectedEvent,
  insertEventType,
  insertHistoricalEvent,
  insertImport,
  insertPlayer,
  insertPressSource,
  insertRequest,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import type { DeletionOutcome } from './event-lists';
import type { Database } from '@/lib/db';
import type { EventRow } from '@/lib/testing';

// 1 December 2026 at noon UTC: the clock of every withdrawal.
const T = toEpochMs(Date.UTC(2026, 11, 1, 12));
const NOTHING_DELETED: DeletionOutcome = { deletedCount: 0, refused: [], unreachable: [] };

/** A database of the test's own, on the clock T. */
async function database(): Promise<Database> {
  onTestFinished(installFakeClock(fixedClock(T)));
  const created = await createTestDatabase();
  onTestFinished(created.close);
  return created.db;
}

/** A historical media storm of the first invented player, which their import added. */
async function historicalEvent(db: Database): Promise<EventRow> {
  await insertEventType(db);
  const player = await insertPlayer(db);
  const request = await insertRequest(db, { playerId: player.id });
  const imported = await insertImport(db, { request });
  return insertHistoricalEvent(db, { playerId: player.id, originImportId: imported.id });
}

describe('the event lists of a withdrawal', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it.each(['1', '2'])(
    '[DSN-26] [CL-DSN-16] [CL-TEL-09] [CL-TAX-09] withdraws and erases by split through the public operations with the lot at %s: only the withdrawal records a fingerprint and grows the counter, only the split leaves a tally exit, and the lists run no Telegram deletion',
    async (lot) => {
      vi.stubEnv('EGOSCOPE_LOT', lot);
      vi.resetModules();
      const withdrawal = await import('./withdraw');
      const db = await database();
      const event = await historicalEvent(db);
      const split = await insertHistoricalEvent(db, {
        playerId: event.playerId,
        originImportId: event.originImportId ?? 0,
        overrides: { referenceDateOn: '2024-12-01' },
      });

      const results = {
        deleted: await withdrawal.deleteSentMessagesAbout(db, event.id),
        withdrawn: await withdrawal.withdrawEvent(db, event.id),
        erased: await db.transaction(async (tx) =>
          withdrawal.eraseEventWithScope(tx, split.id, {
            kind: 'split_erasure',
            sentMessageIds: [],
          }),
        ),
        left: await db.select().from(events),
        exits: await db.select({ reason: tallyExits.exitReason }).from(tallyExits),
      };
      const [ledger] = await db.select({ rows: count() }).from(withdrawalFingerprints);
      const fingerprints = ledger?.rows;
      const counter = await withdrawnEventCount(db);

      expect({ ...results, ledger: { fingerprints, counter } }).toStrictEqual({
        deleted: { sentMessageIds: [], outcome: NOTHING_DELETED },
        withdrawn: ok(NOTHING_DELETED),
        erased: ok(undefined),
        left: [],
        exits: [{ reason: 'erased' }],
        ledger: { fingerprints: 1, counter: 1 },
      });
    },
  );
});

// Event erasers: notifications.

// Event erasers: alerts.

// Event erasers: tracking.

// Event erasers: detection.
/** The public operations with the lot at `lot`, and two players' events: the first has an article of its own and shares the second's (CA-DSN-18). */
async function sharedArticle(lot: string) {
  vi.stubEnv('EGOSCOPE_LOT', lot);
  vi.resetModules();
  const withdrawal = await import('./withdraw');
  const db = await database();
  await insertEventType(db);
  const { id: pressSourceId } = await insertPressSource(db);
  const { id: alone } = await insertArticle(db, { pressSourceId });
  const { id: shared } = await insertArticle(db, { pressSourceId });
  const eventOf = async (source: 'p01' | 'p02', articleIds: readonly number[]) => {
    const { id: playerId } = await insertPlayer(db, { source });
    const { id: playerEventId } = await insertDetectedEvent(db, { playerId });
    for (const articleId of articleIds) {
      const { id: articlePartId } = await insertArticlePart(db, { articleId, playerId });
      const result = await insertClassificationResult(db, { articlePartId });
      const { id: classificationFactId } = await insertClassificationFact(db, {
        classificationResultId: result.id,
        overrides: { outcome: 'attached', notRelevantReason: null, description: null },
      });
      await insertArticleAttachment(db, { articleId, playerEventId, classificationFactId });
    }
    return playerEventId;
  };
  const first = await eventOf('p01', [alone, shared]);
  const second = await eventOf('p02', [shared]);
  const left = async () => ({
    events: await db.select({ id: events.id }).from(events),
    articles: await db.select({ id: articles.id }).from(articles),
    attachments: await db.$count(articleAttachments),
    traces: await db.$count(dedupTraces),
  });
  return { withdrawal, db, first, second, shared, left };
}

describe('the detection eraser in the lists', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it('[CA-COL-27] [CA-DSN-18] [DSN-34] [CL-TAX-09] erases, with the lot at 2, the article of the withdrawn event alone and keeps the shared one, which goes with the other event erased by split', async () => {
    const { withdrawal, db, first, second, shared, left } = await sharedArticle('2');

    expect(await withdrawal.withdrawEvent(db, first)).toStrictEqual(ok(NOTHING_DELETED));
    expect(await left()).toStrictEqual({
      events: [{ id: second }],
      articles: [{ id: shared }],
      attachments: 1,
      traces: 0,
    });
    const erased = await db.transaction(async (tx) =>
      withdrawal.eraseEventWithScope(tx, second, { kind: 'split_erasure', sentMessageIds: [] }),
    );
    expect(erased).toStrictEqual(ok(undefined));
    expect(await left()).toStrictEqual({ events: [], articles: [], attachments: 0, traces: 0 });
  });

  it('[CL-DSN-16] does not run with the lot at 1: the attachment then blocks the withdrawal, which leaves every row', async () => {
    const { withdrawal, db, first, left } = await sharedArticle('1');
    const before = await left();

    await expect(withdrawal.withdrawEvent(db, first)).rejects.toMatchObject({
      cause: { constraint: 'article_attachments_player_event_id_events_id_fk' },
    });

    expect(before).toMatchObject({ attachments: 3 });
    expect(await left()).toStrictEqual(before);
  });
});

// Telegram deletions: notifications.

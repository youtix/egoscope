import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { backtestRequests, createTestDatabase, eventTypes } from '@/lib/db';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertAlertMessage,
  insertEventType,
  insertLeagueSeason,
  insertMessageFact,
  insertNotificationDailyCount,
  insertNotificationMessage,
  insertPlayer,
  insertRequestMessage,
  leaguePlayerId,
  MEDIA_STORM,
  setOwnerParam,
  teamOneGameOn,
} from '@/lib/testing';
import { fixedClock, installFakeClock, startOfLocalDay, toEpochMs, toIsoDate } from '@/lib/time';

import { renderMessage } from './templates';

import type { DigestData } from './templates/data';
import type { NotificationMessageRow } from './types';
import type { Database } from '@/lib/db';

// What a message says, judged again when its turn comes to leave (TEL-02, TEL-23, CL-TEL-14).

const BASE = 'https://egoscope.example.test';
// Judging the content writes nothing (TEL-02): each call runs in a transaction that refuses any write.
const READ_ONLY = { accessMode: 'read only' } as const;
const LOG_LEVELS = ['debug', 'info', 'warn', 'error'] as const;
const P01 = leaguePlayerId('p01');
// The owner's day of 8 November 2026, two days before the game of team 1 on 10 November.
const NOW = toEpochMs(Date.UTC(2026, 10, 8, 12));
const CAP_DAY = '2026-11-08';
// 00:00 on 9 November in Europe/Paris, still 8 November in America/New_York.
const DAY_END = toEpochMs(Date.UTC(2026, 10, 8, 23));
// After the cap day has ended and after the game has started.
const LONG_AFTER = toEpochMs(Date.UTC(2027, 0, 15, 12));
// The longest text that the table of messages records, markup included.
const LIMIT = 4096;
// stored as 1,500 characters in each of the two places that the request writes the name
const AMPERSANDS = 300;
const AFTER_TIP_OFF = '</a> (after tip-off)';
const GAME_STARTED = 'the game has started; the request is still useful for the profile';

/** The function under test and the logger, loaded afresh with the deployment's address or none. */
async function load(appBaseUrl = BASE) {
  vi.resetModules();
  vi.stubEnv('APP_BASE_URL', appBaseUrl);
  const { contentOf } = await import('./delivery-content');
  const { logger } = await import('@/lib/log');
  return { contentOf, logger };
}

/** The text of a content that has one, else empty. */
const textOf = (content: Readonly<{ kind: string; text?: string }>): string => content.text ?? '';

describe('the content of a message when it leaves', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;

  /**
   * The content of `message` judged at `at`, in a read-only transaction, the machine's clock
   * meanwhile at `clockAt`, on the other side of what the test judges.
   */
  const judged = async (
    message: NotificationMessageRow,
    { at = NOW, clockAt = LONG_AFTER, appBaseUrl = BASE } = {},
  ) => {
    const { contentOf } = await load(appBaseUrl);
    const restoreClock = installFakeClock(fixedClock(clockAt));
    const content = await db.transaction(async (tx) => contentOf(tx, message, at), READ_ONLY);
    restoreClock();
    return content;
  };

  const message = async (overrides: Partial<NotificationMessageRow>) =>
    insertNotificationMessage(db, { overrides });

  /** A proposal of a new type grouped into the digest `into`, with its fact or without it. */
  const proposal = async (into: number, typeId: string, { withFact = true } = {}) => {
    await insertEventType(db, { id: typeId, name: `Name of ${typeId}`, status: 'proposed' });
    const grouped = await message({
      kind: 'new_type_proposal',
      status: 'grouped',
      groupedIntoMessageId: into,
    });
    if (withFact) {
      await insertMessageFact(db, { message: grouped, overrides: { eventTypeId: typeId } });
    }
  };

  const reject = async (typeId: string) =>
    db
      .update(eventTypes)
      .set({ status: 'rejected', rejectionReason: 'out_of_scope' })
      .where(eq(eventTypes.id, typeId));

  const cancel = async (requestId: number) =>
    db
      .update(backtestRequests)
      .set({ status: 'canceled', canceledAt: new Date(NOW) })
      .where(eq(backtestRequests.id, requestId));

  const capMessage = async () => message({ kind: 'daily_cap_reached', capDay: CAP_DAY });

  /** The game of team 1 on 10 November, in a season of the league. */
  const game = async () => {
    await insertLeagueSeason(db, '2026-27');
    return teamOneGameOn(db, '2026-11-10');
  };

  beforeEach(async () => {
    onTestFinished(installFakeClock(fixedClock(NOW)));
    const database = await createTestDatabase();
    onTestFinished(database.close);
    ({ db } = database);
    await insertEventType(db);
    await insertPlayer(db);
  }, DATABASE_TEST_TIMEOUT_MS);

  it('[TEL-23] says nothing of a request that was canceled since, and keeps the text of another', async () => {
    const other = await insertPlayer(db, { source: 'p02' });
    const canceled = await insertRequestMessage(db, { playerId: P01 });
    const kept = await insertRequestMessage(db, { playerId: other.id });

    const before = await judged(canceled.message);
    await cancel(canceled.request.id);
    const after = await judged(canceled.message);
    const still = await judged(kept.message);

    expect(before.kind).toBe('text');
    expect(textOf(before)).toContain(`href="${BASE}/backtests/${String(canceled.request.id)}"`);
    expect(after).toStrictEqual({ kind: 'moot' });
    expect(textOf(still)).toContain(`href="${BASE}/backtests/${String(kept.request.id)}"`);
  });

  it('[TEL-23] [TEL-02] gives a digest the lines that still hold, one of them being enough, and writes nothing', async () => {
    const quiet = await message({ kind: 'quiet_hours_digest' });
    await proposal(quiet.id, 'first-proposal');
    await proposal(quiet.id, 'second-proposal');
    const expected: DigestData = {
      kind: 'quiet_hours_digest',
      title: { kind: 'quiet_hours', from: '23:00', to: '08:00' },
      lines: [
        {
          text: 'New type proposed',
          afterTipOff: false,
          url: `${BASE}/types/second-proposal`,
        },
      ],
      moreCount: 0,
      homeUrl: `${BASE}/`,
    };

    await reject('first-proposal');
    const oneLeft = await judged(quiet);
    await reject('second-proposal');
    const noneLeft = await judged(quiet);

    expect(oneLeft).toStrictEqual({ kind: 'text', text: renderMessage(expected, 'Europe/Paris') });
    expect(noneLeft).toStrictEqual({ kind: 'moot' });
  });

  it.each(['quiet_hours_digest', 'pass_digest'] as const)(
    '[TEL-23] says nothing with a %s whose only member lost its fact',
    async (kind) => {
      const digest = await message({ kind });
      await proposal(digest.id, 'lost-proposal', { withFact: false });

      await expect(judged(digest)).resolves.toStrictEqual({ kind: 'moot' });
    },
  );

  it('[TEL-23] sends a grouped message whose game has started, written after tip-off on its line', async () => {
    const { gameId, scheduledStartAt } = await game();
    const quiet = await message({ kind: 'quiet_hours_digest' });
    await insertAlertMessage(db, {
      playerId: P01,
      gameId,
      overrides: { status: 'grouped', groupedIntoMessageId: quiet.id },
    });

    const before = await judged(quiet, { at: toEpochMs(scheduledStartAt - 1) });
    const at = await judged(quiet, { at: scheduledStartAt, clockAt: NOW });

    expect(before.kind).toBe('text');
    expect(textOf(before)).not.toContain('(after tip-off)');
    expect(at.kind).toBe('text');
    expect(textOf(at)).toContain(AFTER_TIP_OFF);
  });

  it('[TEL-23] sends a request whose game has started, saying so', async () => {
    const { gameId, scheduledStartAt } = await game();
    const { message: sent } = await insertRequestMessage(db, { playerId: P01, gameId });

    const before = await judged(sent, { at: toEpochMs(scheduledStartAt - 1) });
    const at = await judged(sent, { at: scheduledStartAt, clockAt: NOW });

    expect(before.kind).toBe('text');
    expect(textOf(before)).not.toContain(GAME_STARTED);
    expect(at.kind).toBe('text');
    expect(textOf(at)).toContain(GAME_STARTED);
  });

  it('[TEL-23] sends a service message, which has no fact', async () => {
    const confirmation = await message({ kind: 'link_confirmation' });

    await expect(judged(confirmation)).resolves.toStrictEqual({
      kind: 'text',
      text: renderMessage(
        { kind: 'link_confirmation', settingsUrl: `${BASE}/settings/notifications` },
        'Europe/Paris',
      ),
    });
  });

  it("[TEL-23] says nothing of a cap message once its day has ended in the owner's zone", async () => {
    await insertNotificationDailyCount(db, {
      capDay: toIsoDate(CAP_DAY),
      overrides: { sentCount: 12 },
    });
    const capped = await capMessage();
    const written = (zone: string) => ({
      kind: 'text',
      text: renderMessage(
        {
          kind: 'daily_cap_reached',
          sentCount: 12,
          nextDayStartsAt: startOfLocalDay(toIsoDate('2026-11-09'), zone),
          homeUrl: `${BASE}/`,
        },
        zone,
      ),
    });

    const ofTheDay = await judged(capped);
    const lastInstant = await judged(capped, { at: toEpochMs(DAY_END - 1) });
    const ended = await judged(capped, { at: DAY_END, clockAt: NOW });
    await setOwnerParam(db, 'display.timeZone', 'America/New_York');
    const elsewhere = await judged(capped, { at: DAY_END });

    expect(ofTheDay).toStrictEqual(written('Europe/Paris'));
    expect(lastInstant).toStrictEqual(written('Europe/Paris'));
    expect(ended).toStrictEqual({ kind: 'moot' });
    expect(elsewhere).toStrictEqual(written('America/New_York'));
  });

  it('[TEL-23] says nothing of a cap message of an ended day, even where nothing can be composed', async () => {
    const capped = await capMessage();

    await expect(
      judged(capped, { at: DAY_END, clockAt: NOW, appBaseUrl: '' }),
    ).resolves.toStrictEqual({ kind: 'moot' });
  });

  it('[CL-TEL-29] does not compose an alert whose profile values are still pending', async () => {
    const { gameId } = await game();
    const { message: alert } = await insertAlertMessage(db, {
      playerId: P01,
      gameId,
      isProfilePending: true,
    });

    await expect(judged(alert)).resolves.toStrictEqual({
      kind: 'not_composed',
      reason: 'profile_pending',
    });
  });

  it("[TEL-07] composes no message without the app's address, which its link needs", async () => {
    const confirmation = await message({ kind: 'link_confirmation' });

    await expect(judged(confirmation, { appBaseUrl: '' })).resolves.toStrictEqual({
      kind: 'not_composed',
      reason: 'app_base_url_missing',
    });
  });

  it('[CL-TEL-14] tells apart a text past 4,096 characters as stored, markup included, unless moot', async () => {
    const player = await insertPlayer(db, {
      source: 'p02',
      overrides: { displayName: `Oren ${'&'.repeat(AMPERSANDS)}` },
    });
    const { message: sent, request } = await insertRequestMessage(db, { playerId: player.id });
    const rename = async (name: string) =>
      db.update(eventTypes).set({ name }).where(eq(eventTypes.id, MEDIA_STORM));
    const short = await judged(sent);
    const name = `Media storm${'x'.repeat(LIMIT - textOf(short).length)}`;

    await rename(name);
    const full = await judged(sent);
    await rename(`${name}x`);
    const over = await judged(sent);
    await cancel(request.id);
    const canceled = await judged(sent);

    expect([short.kind, full.kind]).toStrictEqual(['text', 'text']);
    expect(textOf(full)).toHaveLength(LIMIT);
    // once in the text, so that one more character of the name makes the text one longer
    expect(textOf(full).split(name)).toHaveLength(2);
    expect(textOf(full).replaceAll('&amp;', '&').length).toBeLessThan(LIMIT);
    expect([over, canceled]).toStrictEqual([{ kind: 'too_long' }, { kind: 'moot' }]);
  });

  it('writes no log line, whatever it answers', async () => {
    const { gameId } = await game();
    const { message: pending } = await insertAlertMessage(db, {
      playerId: P01,
      gameId,
      isProfilePending: true,
    });
    const confirmation = await message({ kind: 'link_confirmation' });
    const quiet = await message({ kind: 'quiet_hours_digest' });
    const long = await message({ kind: 'new_type_proposal' });
    await insertEventType(db, {
      id: 'long-proposal',
      name: 'x'.repeat(LIMIT),
      status: 'proposed',
    });
    await insertMessageFact(db, { message: long, overrides: { eventTypeId: 'long-proposal' } });
    const { contentOf, logger } = await load();
    const spies = LOG_LEVELS.map((level) =>
      vi.spyOn(logger, level).mockImplementation(() => undefined),
    );
    const kinds: string[] = [];

    for (const each of [confirmation, quiet, long, pending]) {
      const content = await db.transaction(async (tx) => contentOf(tx, each, NOW), READ_ONLY);
      kinds.push(content.kind);
    }

    expect(kinds).toStrictEqual(['text', 'moot', 'too_long', 'not_composed']);
    expect(spies.flatMap((spy) => spy.mock.calls)).toStrictEqual([]);
  });
});

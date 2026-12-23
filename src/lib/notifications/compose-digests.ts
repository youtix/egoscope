// The composition of the digests and of the service messages (TEL-16, TEL-19, TEL-20,
// TEL-23, CL-TEL-07, CL-TEL-11, CL-TEL-12, CL-TEL-19): a digest's lines come from the facts
// of the messages it groups, each composed now, one line and one link per message whose fact
// still holds; nothing of them is stored before the send.

import { and, asc, eq, inArray, ne } from 'drizzle-orm';

import { games, notificationDailyCounts, notificationMessages, taskRuns } from '@/lib/db';
import { paths } from '@/lib/navigation';
import { getParam } from '@/lib/params';
import { ok } from '@/lib/result';
import { addDays, startOfLocalDay, toEpochMs, toIsoDate } from '@/lib/time';
import { valueLabel } from '@/lib/wording';

import { instant, present } from './compose-reads';
import { digestLines } from './restraint';
import { renderMessage } from './templates';

import type {
  ComposeContext,
  ComposeOutcome,
  ComposeRefusal,
  Composition,
  Reader,
} from './compose-reads';
import type { DigestData, DigestLine, ServiceMessageData } from './templates/data';
import type { NotificationMessageRow } from './types';
import type { Result } from '@/lib/result';
import type { EpochMs } from '@/lib/time';

/** Composes the message `messageId` now, as `composeMessage` does: a digest's member. */
export type ComposeMember = (messageId: number) => Promise<ComposeOutcome>;

type Kind = NotificationMessageRow['kind'];

// The kinds of message that a digest details, one line each (TEL-19, CL-TEL-11).
type LineKind = Exclude<Kind, DigestData['kind'] | ServiceMessageData['kind']>;

const DIGEST_KINDS: ReadonlySet<Kind> = new Set<DigestData['kind']>([
  'pass_digest',
  'quiet_hours_digest',
  'catch_up',
]);

const LINE_KINDS: ReadonlySet<Kind> = new Set<LineKind>([
  'alert',
  'alert_update',
  'backtest_request_to_do',
  'deadline_changed',
  'deadline_reminder',
  'tracked_game_result',
  'new_type_proposal',
  'incident_start',
  'incident_reminder',
  'incident_end',
  'export_reminder',
]);

// The separator after "Egoscope" in every first line, which a digest's line leaves out.
const TITLE_SEPARATOR = ' · ';

// The entities of Telegram's HTML mode in a first line, `&amp;` last (TEL-08).
const ENTITIES: readonly (readonly [string, string])[] = [
  ['&lt;', '<'],
  ['&gt;', '>'],
  ['&quot;', '"'],
  ['&amp;', '&'],
];

type Member = Readonly<{ row: NotificationMessageRow; composition: Composition }>;

/** Whether a message of kind `kind` is detailed in a digest, one line. */
function isLineKind(kind: Kind): kind is LineKind {
  return LINE_KINDS.has(kind);
}

/**
 * The plain words of a message's first line, without its markup nor "Egoscope · ": the
 * text of its line in a digest, which the digest's template escapes in its turn.
 */
function lineText(text: string): string {
  const [first = ''] = text.split('\n', 1);
  let words = first.replaceAll(/<\/?b>/gu, '');
  for (const [entity, character] of ENTITIES) {
    words = words.replaceAll(entity, () => character);
  }
  const separator = words.indexOf(TITLE_SEPARATOR);
  return separator === -1 ? words : words.slice(separator + TITLE_SEPARATOR.length);
}

/** `rows`, each digest among them replaced by the messages it grouped (CL-TEL-12). */
async function expand(
  db: Reader,
  rows: readonly NotificationMessageRow[],
): Promise<readonly NotificationMessageRow[]> {
  const leaves = rows.filter((row) => !DIGEST_KINDS.has(row.kind));
  const digestIds = rows.filter((row) => DIGEST_KINDS.has(row.kind)).map((row) => row.id);
  if (digestIds.length === 0) {
    return leaves;
  }
  const grouped = await db
    .select()
    .from(notificationMessages)
    .where(inArray(notificationMessages.groupedIntoMessageId, digestIds))
    .orderBy(asc(notificationMessages.id));
  return [...leaves, ...(await expand(db, grouped))];
}

/** The start of each member's game, by game. */
async function tipOffs(
  db: Reader,
  members: readonly NotificationMessageRow[],
): Promise<ReadonlyMap<number, EpochMs>> {
  const ids = members.map((member) => member.gameId).filter((id) => id !== null);
  if (ids.length === 0) {
    return new Map();
  }
  const rows = await db
    .select({ id: games.id, startAt: games.scheduledStartAt })
    .from(games)
    .where(inArray(games.id, ids));
  return new Map(rows.map((row) => [row.id, instant(row.startAt)]));
}

/**
 * Each member composed now; one that cannot be composed has no line (TEL-23), but an alert
 * whose profile values are not in its sheet yet holds the whole digest back, which the
 * delivery asks for again, rather than leave with the alert unsent (TEL-11, CL-TEL-13).
 */
async function composeMembers(
  members: readonly NotificationMessageRow[],
  composeMember: ComposeMember,
): Promise<Result<readonly Member[], ComposeRefusal>> {
  const composed: Member[] = [];
  for (const row of members) {
    const outcome = await composeMember(row.id);
    if (outcome.ok) {
      composed.push({ row, composition: outcome.value });
    } else if (outcome.error === 'profile_pending') {
      return outcome;
    }
  }
  return ok(composed);
}

/**
 * The lines of a digest (TEL-19, CL-TEL-11, CL-TEL-12): one per member whose fact still
 * holds, its first line's words and its link, "after tip-off" once its game has started; in
 * the digest's order, at most `notifications.maxDetailedFacts`, the others counted.
 */
async function linesOf(
  context: ComposeContext,
  composed: readonly Member[],
): Promise<Readonly<{ lines: readonly DigestLine[]; moreCount: number }>> {
  const starts = await tipOffs(
    context.db,
    composed.map((member) => member.row),
  );
  const holding: Readonly<{
    member: Member;
    kind: LineKind;
    tipOff: EpochMs | undefined;
    createdAt: EpochMs;
  }>[] = [];
  for (const member of composed) {
    const { kind, gameId, createdAt } = member.row;
    if (!isLineKind(kind) || member.composition.facts.every((fact) => !fact.holds)) {
      continue;
    }
    const tipOff = gameId === null ? undefined : starts.get(gameId);
    holding.push({ member, kind, tipOff, createdAt: instant(createdAt) });
  }
  const max = await getParam(context.db, 'notifications.maxDetailedFacts');
  const { detailed, moreCount } = digestLines(holding, max);
  const lines = detailed.map(({ member: { composition } }) => ({
    text: lineText(renderMessage(composition.data, context.zone)),
    afterTipOff: composition.facts.some((fact) => fact.hasGameStarted),
    url: composition.url,
  }));
  return { lines, moreCount };
}

/**
 * The title of a pass digest of other facts than tracked results (CL-TEL-11): the task and the
 * start of the first run of its pass, the other runs of which chain to it or are due with it.
 * Without one, for a digest without a pass or a run purged since, the task that writes the
 * digests and the instant this one was written.
 */
async function passTitle({ db, message }: ComposeContext): Promise<DigestData['title']> {
  const { passId, createdAt } = message;
  const runs =
    passId === null
      ? []
      : await db
          .select({ taskKey: taskRuns.taskKey, startedAt: taskRuns.startedAt })
          .from(taskRuns)
          .where(eq(taskRuns.passId, passId))
          .orderBy(asc(taskRuns.startedAt), asc(taskRuns.id))
          .limit(1);
  const [first = { taskKey: 'notification-dispatch' as const, startedAt: createdAt }] = runs;
  return {
    kind: 'pass',
    taskName: valueLabel('TaskKey', first.taskKey),
    // The scheduler gives a run its pass and its start at once.
    passStartedAt: instant(present(first.startedAt, 'start of the pass')),
  };
}

/** The title of a digest (CL-TEL-11, CL-TEL-12). */
async function titleOf(
  context: ComposeContext,
  kind: DigestData['kind'],
  read: Readonly<{ members: readonly Member[]; covered: readonly NotificationMessageRow[] }>,
): Promise<DigestData['title']> {
  if (kind === 'quiet_hours_digest') {
    const { start, end } = await getParam(context.db, 'notifications.quietHours');
    return { kind: 'quiet_hours', from: start, to: end };
  }
  if (kind === 'catch_up') {
    const failures = read.covered
      .map((row) => row.firstFailureAt)
      .filter((at) => at !== null)
      .map((at) => instant(at));
    const periodStartAt = toEpochMs(Math.min(context.now, ...failures));
    return { kind: 'catch_up', periodStartAt, periodEndAt: context.now };
  }
  const { members } = read;
  return members.every((member) => member.row.kind === 'tracked_game_result')
    ? { kind: 'tracked_results', count: members.length }
    : passTitle(context);
}

/** The messages a digest covers: those grouped into it, or for the catch-up the failed ones. */
async function coveredBy(
  context: ComposeContext,
  kind: DigestData['kind'],
): Promise<readonly NotificationMessageRow[]> {
  const covered =
    kind === 'catch_up'
      ? and(
          eq(notificationMessages.status, 'failed'),
          ne(notificationMessages.kind, 'test_message'),
        )
      : eq(notificationMessages.groupedIntoMessageId, context.message.id);
  return context.db
    .select()
    .from(notificationMessages)
    .where(covered)
    .orderBy(asc(notificationMessages.id));
}

/**
 * A pass digest, the quiet-hours digest or the catch-up (TEL-19, TEL-20, CL-TEL-11,
 * CL-TEL-12): the messages it groups, or for the catch-up the failed messages, the test
 * message aside, each digest among them read through the messages it grouped. The digest
 * keeps none of their text: each is composed now, and its facts are the digest's. A pass digest
 * is titled by the first run of its pass, or by their number when its facts are all tracked
 * results (CL-TEL-11). An alert among them whose profile values are not in yet refuses the
 * digest (`profile_pending`).
 */
export async function composeDigest(
  context: ComposeContext,
  kind: DigestData['kind'],
  composeMember: ComposeMember,
): Promise<ComposeOutcome> {
  const covered = await coveredBy(context, kind);
  const leaves = await expand(context.db, covered);
  const composed = await composeMembers(leaves, composeMember);
  if (!composed.ok) {
    return composed;
  }
  const members = composed.value;
  const { lines, moreCount } = await linesOf(context, members);
  const title = await titleOf(context, kind, { members, covered });
  const homeUrl = context.url(paths.home());
  return ok({
    data: { kind, title, lines, moreCount, homeUrl },
    url: homeUrl,
    facts: members.flatMap((member) => member.composition.facts),
  });
}

/**
 * A service message (TEL-16, CL-TEL-02, CL-TEL-07, CL-TEL-19): the link confirmation, the
 * test message sent now, the daily cap with that day's count and the start of the next
 * owner's day, or the notice that the chat is no longer linked. It has no fact.
 */
export async function composeServiceMessage(
  context: ComposeContext,
  kind: ServiceMessageData['kind'],
): Promise<ComposeOutcome> {
  const { message, url } = context;
  const settingsUrl = url(paths.notifications());
  const homeUrl = url(paths.home());
  switch (kind) {
    case 'link_confirmation': {
      return ok({ data: { kind, settingsUrl }, url: settingsUrl, facts: [] });
    }
    case 'test_message': {
      return ok({ data: { kind, sentAt: context.now, settingsUrl }, url: settingsUrl, facts: [] });
    }
    case 'daily_cap_reached': {
      const day = toIsoDate(present(message.capDay, 'cap day'));
      const [count] = await context.db
        .select({ sent: notificationDailyCounts.sentCount })
        .from(notificationDailyCounts)
        .where(eq(notificationDailyCounts.capDay, day));
      const nextDayStartsAt = startOfLocalDay(addDays(day, 1), context.zone);
      return ok({
        data: { kind, sentCount: count?.sent ?? 0, nextDayStartsAt, homeUrl },
        url: homeUrl,
        facts: [],
      });
    }
    case 'chat_unlinked_notice': {
      return ok({ data: { kind }, url: homeUrl, facts: [] });
    }
  }
}

// Writes the messages of one pass (TEL-17 to TEL-21, notifications domain model §2.2): each
// message allowed by the link and the switches, one per fact through the unique fact rows, its
// urgency and its deferral decided at creation, and the pass digest that groups the others.
// The text stays unwritten: the delivery composes it at send time. Internal to the module.

import { eq, inArray } from 'drizzle-orm';

import {
  games,
  notificationMessageEvents,
  notificationMessageFacts,
  notificationMessages,
} from '@/lib/db';
import { record } from '@/lib/journal';
import { getParams } from '@/lib/params';
import { gameDay, gameDayStart, toEpochMs } from '@/lib/time';

import { categoryOf } from './linking';
import { groupPass, isUrgent, releaseAt } from './restraint';
import { isLinked, isOn, keepHeard } from './switches';

import type { Draft } from './dispatch-subjects';
import type { Transaction } from '@/lib/db';
import type { ParamReader } from '@/lib/params';
import type { EpochMs } from '@/lib/time';

/** A message written: its draft, its row's identifier, its urgency, and when it leaves if later. */
type Written = Readonly<{
  draft: Draft;
  id: number;
  kind: Draft['kind'];
  isUrgent: boolean;
  untilAt: EpochMs | null;
  later: EpochMs | null;
}>;

/** What every message of a pass is decided by: the instant, the pass, the settings and the tip-offs. */
type Composition = Readonly<{
  at: EpochMs;
  passId: string | null;
  params: ParamReader;
  tipOffs: ReadonlyMap<number, EpochMs>;
}>;

/** The digest of a pass and the messages it grouped. */
type Grouping = Readonly<{ digestId: number; grouped: readonly Written[] }>;

/**
 * The tip-off of each game of `drafts`, a game whose time is to be determined counting as
 * started at 00:00 US Eastern of its day (TEL-21, CL-TEL-32).
 */
export async function tipOffsOf(
  tx: Transaction,
  drafts: readonly Pick<Draft, 'gameId'>[],
): Promise<ReadonlyMap<number, EpochMs>> {
  const gameIds = drafts.map(({ gameId }) => gameId).filter((gameId) => gameId !== null);
  const ids = [...new Set(gameIds)];
  if (ids.length === 0) {
    return new Map<number, EpochMs>();
  }
  const { id, scheduledStartAt, isStartTimeTbd } = games;
  const rows = await tx
    .select({ id, scheduledStartAt, isStartTimeTbd })
    .from(games)
    .where(inArray(id, ids));
  return new Map(
    rows.map((row) => {
      const start = toEpochMs(row.scheduledStartAt.getTime());
      return [row.id, row.isStartTimeTbd ? gameDayStart(gameDay(start)) : start] as const;
    }),
  );
}

/**
 * Inserts the message of `draft` with its fact rows, and drops it when a fact already has its
 * message (TEL-17): one fact, one message, by the unique fact rows. Gives the identifier kept.
 */
async function insertOnce(
  tx: Transaction,
  draft: Draft,
  columns: typeof notificationMessages.$inferInsert,
): Promise<readonly number[]> {
  const inserted = await tx
    .insert(notificationMessages)
    .values(columns)
    .returning({ id: notificationMessages.id });
  const kept: number[] = [];
  for (const { id: messageId } of inserted) {
    const facts = draft.facts.map((fact) => ({ ...fact, messageId, messageKind: draft.kind }));
    const rows = await tx
      .insert(notificationMessageFacts)
      .values(facts)
      .onConflictDoNothing()
      .returning({ id: notificationMessageFacts.id });
    if (rows.length === 0) {
      await tx.delete(notificationMessages).where(eq(notificationMessages.id, messageId));
    } else {
      kept.push(messageId);
    }
  }
  return kept;
}

/**
 * Writes the message of `draft` at `at` (TEL-19 to TEL-21, CL-TEL-22, CL-TEL-32): urgent when
 * its kind can be and its game tips off during the quiet hours under way; deferred to their end
 * when it is not urgent and falls due during them; due later when its draft says so.
 */
async function writeOne(tx: Transaction, draft: Draft, composition: Composition) {
  const { at, params, tipOffs } = composition;
  const quietHours = params.get('notifications.quietHours');
  const zone = params.get('display.timeZone');
  const tipOff = draft.gameId === null ? undefined : tipOffs.get(draft.gameId);
  const candidate = { kind: draft.kind, tipOff, isLate: draft.isLate };
  const context = {
    at,
    quietHours,
    zone,
    urgentException: params.get('notifications.urgentException'),
  };
  const isUrgentNow = isUrgent(candidate, context);
  const dueAt = toEpochMs(Math.max(at, draft.dueAt ?? at));
  const release = releaseAt(dueAt, quietHours, zone);
  const untilAt = !isUrgentNow && release > dueAt ? release : null;
  const later = untilAt ?? (dueAt > at ? dueAt : null);
  const ids = await insertOnce(tx, draft, {
    kind: draft.kind,
    status: untilAt === null ? 'to_send' : 'deferred',
    isUrgent: isUrgentNow,
    passId: draft.passId,
    playerId: draft.playerId,
    gameId: draft.gameId,
    createdAt: new Date(at),
    scheduledSendAt: later === null ? null : new Date(later),
  });
  const { kind } = draft;
  return ids.map((id): Written => ({ draft, id, kind, isUrgent: isUrgentNow, untilAt, later }));
}

/** Journals that each message of `messages` was grouped into a digest (TEL-19, TEL-20). */
export async function journalGrouped(
  tx: Transaction,
  messages: readonly Readonly<{ id: number; kind: Draft['kind'] }>[],
): Promise<void> {
  for (const { id: notificationMessageId, kind } of messages) {
    const category = categoryOf(kind);
    if (category === undefined) {
      continue;
    }
    const params = { category };
    await record(tx, { messageKey: 'telegram_message_grouped', notificationMessageId, params });
  }
}

/** Journals that each message of `messages` was deferred to the end of the quiet hours (TEL-20). */
async function journalDeferred(tx: Transaction, messages: readonly Written[]): Promise<void> {
  for (const { id: notificationMessageId, kind, untilAt } of messages) {
    const category = categoryOf(kind);
    if (category === undefined || untilAt === null) {
      continue;
    }
    const params = { category, untilAt };
    await record(tx, { messageKey: 'telegram_message_deferred', notificationMessageId, params });
  }
}

/**
 * Groups into the digest of the pass the messages of `written` due now that leave with it
 * (TEL-19, CL-TEL-11), when more than one does: urgent ones and alerts up to
 * `notifications.alertGroupingThreshold` leave alone. A pass that has its digest already
 * groups nothing more, and nothing leaves with no pass.
 */
async function groupIntoDigest(
  tx: Transaction,
  written: readonly Written[],
  { at, passId, params }: Composition,
): Promise<Grouping | null> {
  const leaving = written.filter(({ draft, later }) => later === null && draft.passId === passId);
  const { digest } = groupPass(leaving, params.get('notifications.alertGroupingThreshold'));
  if (passId === null || digest.length === 0) {
    return null;
  }
  const [created] = await tx
    .insert(notificationMessages)
    .values({ kind: 'pass_digest', passId, createdAt: new Date(at) })
    .onConflictDoNothing()
    .returning({ id: notificationMessages.id });
  if (created === undefined) {
    return null;
  }
  const set = { status: 'grouped', groupedIntoMessageId: created.id } as const;
  const ids = digest.map(({ id }) => id);
  await tx.update(notificationMessages).set(set).where(inArray(notificationMessages.id, ids));
  await journalGrouped(tx, digest);
  return { digestId: created.id, grouped: digest };
}

/** Writes the event rows: those of each message that leaves alone, and the digest's (CL-TEL-31). */
async function writeEvents(
  tx: Transaction,
  written: readonly Written[],
  grouping: Grouping | null,
): Promise<void> {
  const grouped = new Set(grouping?.grouped.map(({ id }) => id));
  const rows = new Map<string, Readonly<{ messageId: number; playerEventId: number }>>();
  for (const { id, draft } of written) {
    const messageId = grouping !== null && grouped.has(id) ? grouping.digestId : id;
    for (const playerEventId of draft.eventIds) {
      rows.set(`${String(messageId)}:${String(playerEventId)}`, { messageId, playerEventId });
    }
  }
  if (rows.size > 0) {
    await tx.insert(notificationMessageEvents).values([...rows.values()]);
  }
}

/**
 * Writes the messages that `drafts` of one pass give at `at` (TEL-17 to TEL-21, TEL-24, TEL-25,
 * TEL-28, CL-TEL-11, CL-TEL-31): none while no chat is linked; only those whose switches are on
 * now and were on when their fact was recorded; each to send, urgent or deferred to the end of
 * the quiet hours with a journal entry; those due now of the pass grouped into its digest, which
 * carries their event rows, with a journal entry each. Gives the instants of the messages due
 * later, which the wake plan must not miss.
 */
export async function writeDrafts(
  tx: Transaction,
  drafts: readonly Draft[],
  { at, passId }: Readonly<{ at: EpochMs; passId: string | null }>,
): Promise<readonly EpochMs[]> {
  if (drafts.length === 0 || !(await isLinked(tx))) {
    return [];
  }
  const params = await getParams(tx);
  const allowed = drafts.filter((draft) => isOn(params, draft.kind, draft.isInconclusive));
  const heard = await keepHeard({ db: tx, params }, allowed, ({ kind, isInconclusive, bornAt }) =>
    bornAt === null ? null : { kind, isInconclusive, at: bornAt },
  );
  const composition = { at, passId, params, tipOffs: await tipOffsOf(tx, heard) };
  const written: Written[] = [];
  for (const draft of heard) {
    written.push(...(await writeOne(tx, draft, composition)));
  }
  await writeEvents(tx, written, await groupIntoDigest(tx, written, composition));
  await journalDeferred(tx, written);
  return written.map(({ later }) => later).filter((later) => later !== null);
}

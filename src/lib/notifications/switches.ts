// The settings that let a message be created (notifications domain model §2.2, §4, TEL-24,
// TEL-25, TEL-28): the link and the switches in force, and whether the switches were all on at
// an instant of the past, so that nothing the owner silenced is given later, a reminder that
// fell due or a fact that was emitted while one of them was off (TEL-25, CL-TEL-20). Internal
// to the module: the barrel exports nothing of it.

import { and, eq, gt, inArray } from 'drizzle-orm';

import { parameterChanges, telegramLinks } from '@/lib/db';
import { valueAt } from '@/lib/params';
import { toEpochMs } from '@/lib/time';

import { categoryOf } from './linking';

import type { NotificationMessageRow } from './types';
import type { Database, Transaction } from '@/lib/db';
import type { ParamReader } from '@/lib/params';

type Reader = Database | Transaction;
type MessageKind = NotificationMessageRow['kind'];

/** The switch of a category of messages (TEL-24). */
export type Category =
  | 'notifications.category.backtestRequests'
  | 'notifications.category.alerts'
  | 'notifications.category.trackedResults'
  | 'notifications.category.typeProposals'
  | 'notifications.category.incidents';

/** A sub-option of a category, which counts as its category (TEL-24). */
type SubOption =
  | 'notifications.reminderEnabled'
  | 'notifications.inconclusiveAlerts'
  | 'notifications.incidentEnd';

/** The master switch, a category or a sub-option. */
type SwitchKey = 'notifications.enabled' | Category | SubOption;

/** A message to judge: its kind, whether it is an inconclusive alert, and the instant judged. */
type Judged = Readonly<{ kind: MessageKind; isInconclusive?: boolean; at: number }>;

// The switch of each category that categoryOf gives (notifications domain model §4).
const CATEGORY_KEYS = new Map<NonNullable<ReturnType<typeof categoryOf>>, Category>([
  ['backtest_requests', 'notifications.category.backtestRequests'],
  ['alerts', 'notifications.category.alerts'],
  ['tracked_results', 'notifications.category.trackedResults'],
  ['type_proposals', 'notifications.category.typeProposals'],
  ['incidents', 'notifications.category.incidents'],
]);
// The kinds that a sub-option governs besides the inconclusive alerts (domain model §4).
const SUB_OPTIONS = new Map<MessageKind, SubOption>([
  ['deadline_reminder', 'notifications.reminderEnabled'],
  ['incident_end', 'notifications.incidentEnd'],
]);
const INCONCLUSIVE: SubOption = 'notifications.inconclusiveAlerts';

/**
 * The switches that a message of `kind` needs on, an alert inconclusive when `isInconclusive`
 * says so (TEL-16, TEL-24, TEL-25, notifications domain model §4): the master switch, then its
 * category and the sub-option of a deadline reminder, an inconclusive alert or an incident end;
 * the master switch alone for a service message or a digest, which have no category.
 */
export function switchesOf(kind: MessageKind, isInconclusive = false): readonly SwitchKey[] {
  const category = categoryOf(kind);
  const categoryKey = category === undefined ? undefined : CATEGORY_KEYS.get(category);
  const subOption = isInconclusive && kind === 'alert' ? INCONCLUSIVE : SUB_OPTIONS.get(kind);
  const keys = ['notifications.enabled', categoryKey, subOption] as const;
  return keys.filter((key) => key !== undefined);
}

/** Whether every switch that a message of `kind` needs is on in `params` (TEL-24, TEL-25). */
export function isOn(params: ParamReader, kind: MessageKind, isInconclusive = false): boolean {
  return switchesOf(kind, isInconclusive).every((key) => params.get(key));
}

/** Whether a chat is linked (TEL-28, TEL-30). */
export async function isLinked(db: Reader): Promise<boolean> {
  const { status } = telegramLinks;
  const links = await db.select({ status }).from(telegramLinks).where(eq(status, 'linked'));
  return links.length > 0;
}

/**
 * Whether a message of `category` may be created: the chat linked, and the master switch and
 * the category on (domain model §2.2, TEL-24, TEL-25, TEL-30).
 */
export async function canNotify(
  db: Reader,
  params: ParamReader,
  category: Category,
): Promise<boolean> {
  const areOn = params.get('notifications.enabled') && params.get(category);
  return areOn && (await isLinked(db));
}

/** The keys among `keys` changed after `instant`, in one statement. */
async function changedAfter(db: Reader, keys: readonly SwitchKey[], instant: number) {
  const { parameterKey, changedAt } = parameterChanges;
  const after = gt(changedAt, new Date(instant));
  const rows = await db
    .selectDistinct({ key: parameterKey })
    .from(parameterChanges)
    .where(and(inArray(parameterKey, [...keys]), after));
  return new Set(rows.map(({ key }) => key));
}

/** Whether `wasOn` says that every key of `keys` was on, reading no key after one that was off. */
async function areAllOn(
  keys: readonly SwitchKey[],
  wasOn: (key: SwitchKey) => Promise<boolean>,
): Promise<boolean> {
  for (const key of keys) {
    if (!(await wasOn(key))) {
      return false;
    }
  }
  return true;
}

/**
 * Keeps the items of `items` whose message had all its switches on at the instant `judgedOf`
 * gives, the items it gives none for kept unjudged (TEL-25, CL-TEL-20; coordinator ruling of
 * 19 December): the master switch, the category and the sub-option of its kind as the history
 * of their changes holds them then (`valueAt`), read once per key and distinct instant, and
 * only for a key changed after the earliest instant judged, any other key holding then the
 * value in force that `params` gives. One statement finds the changed keys; none is sent when
 * no item is judged.
 */
export async function keepHeard<T>(
  { db, params }: Readonly<{ db: Reader; params: ParamReader }>,
  items: readonly T[],
  judgedOf: (item: T) => Judged | null,
): Promise<readonly T[]> {
  const judged = items.map((item) => ({ item, one: judgedOf(item) }));
  const asked = judged.flatMap(({ one }) => (one === null ? [] : [one]));
  if (asked.length === 0) {
    return items;
  }
  const keys = [...new Set(asked.flatMap((one) => switchesOf(one.kind, one.isInconclusive)))];
  const changed = await changedAfter(db, keys, Math.min(...asked.map(({ at }) => at)));
  const read = new Map<string, boolean>();
  const wasOn = async (key: SwitchKey, at: number): Promise<boolean> => {
    const id = `${key}@${String(at)}`;
    const isOnThen = changed.has(key)
      ? (read.get(id) ?? (await valueAt(db, key, toEpochMs(at))))
      : params.get(key);
    read.set(id, isOnThen);
    return isOnThen;
  };
  const kept: T[] = [];
  for (const { item, one } of judged) {
    const isHeard = async () =>
      one === null ||
      areAllOn(switchesOf(one.kind, one.isInconclusive), async (key) => wasOn(key, one.at));
    if (await isHeard()) {
      kept.push(item);
    }
  }
  return kept;
}

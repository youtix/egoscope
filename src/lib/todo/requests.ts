import { outdatedPrompts, requestsToDo } from '@/lib/backtests';
import { getParam } from '@/lib/params';
import { now, toEpochMs } from '@/lib/time';

import type {
  BacktestRequestKind,
  BacktestRequestTrigger,
  OutdatedType,
  RequestDeadline,
  RequestPlayer,
} from '@/lib/backtests';
import type { Database, Transaction } from '@/lib/db';
import type { Lot } from '@/lib/env';
import type { EpochMs } from '@/lib/time';

type Reader = Database | Transaction;

/** The object a to-do item of a request opens: the request's screen, by its identifier. */
export type RequestRef = Readonly<{ kind: 'request'; id: number }>;

/**
 * A request's deadline as an item carries it (BKT-16, CL-BKT-24): the start of the
 * game, with the mark that its time is to be determined, which `formatTimeRemaining` of
 * `@/lib/time` takes as it is; "no game scheduled" with its reason; or the refusal of
 * the read of the schedule.
 */
export type RequestItemDeadline =
  | Readonly<{ kind: 'game'; scheduledStartAt: EpochMs; isStartTimeTbd: boolean }>
  | Exclude<RequestDeadline, Readonly<{ kind: 'game' }>>;

/**
 * A request to do in the to-do list: its player, trigger and kind, its deadline, whether
 * that deadline is soon, when its prompt was last copied and the types whose sheet changed
 * since the prompt was produced (IHM-20, BKT-17, BKT-20, TAX-23). `outdatedTypes` is empty
 * while the prompt rests on the sheets in force.
 */
export type RequestTodoItem = Readonly<{
  ref: RequestRef;
  id: number;
  reference: string;
  player: RequestPlayer;
  trigger: BacktestRequestTrigger;
  requestKind: BacktestRequestKind;
  deadline: RequestItemDeadline;
  isDeadlineSoon: boolean;
  lastCopiedAt: EpochMs | null;
  outdatedTypes: readonly OutdatedType[];
}>;

/** A Lot 2 reaction of the to-do list: the items its module adds to the requests section. */
type RequestReaction = (db: Reader) => Promise<readonly RequestTodoItem[]>;

const LOT_2: Lot = 2;
const MS_PER_HOUR = 3_600_000;

// The to-do reaction list of module map 1.10 (CL-DSN-16): one slot per Lot 2 module, which
// the task that module names fills with one import and one entry, with its test.
//
// The slot of `detection` (UI-todo-lot2) adds the requests born of a detection: their
// attached events, the urgent order of `rankedTodoRequests` and BKT-18's "played" mention.
// Lot 1 has no such request, so nothing here reads one.
const LOT_2_REACTIONS: readonly RequestReaction[] = [];

// The item's deadline: the engine's `daysRemaining` is left out, the screen counts the
// days itself from the start.
function deadlineOf(deadline: RequestDeadline): RequestItemDeadline {
  if (deadline.kind !== 'game') {
    return deadline;
  }
  return {
    kind: 'game',
    scheduledStartAt: toEpochMs(deadline.scheduledStartAt),
    isStartTimeTbd: deadline.isStartTimeTbd,
  };
}

// Whether the game of the deadline starts less than `hours` after `at` (IHM-20).
function isSoon(deadline: RequestDeadline, at: EpochMs, hours: number): boolean {
  return deadline.kind === 'game' && deadline.scheduledStartAt - at < hours * MS_PER_HOUR;
}

// The request to do, each with its warning, in the order of the read; the parameter and the
// prompts are read only when a request waits.
async function toDoItems(db: Reader): Promise<readonly RequestTodoItem[]> {
  const at = now();
  const requests = await requestsToDo(db, at);
  if (requests.length === 0) {
    return [];
  }
  const [hours, outdated] = await Promise.all([
    getParam(db, 'display.deadlineSoonHours'),
    outdatedPrompts(db, at),
  ]);
  const outdatedBy = new Map(outdated.map((prompt) => [prompt.id, prompt.types]));
  return requests.map((request) => ({
    ref: { kind: 'request', id: request.id },
    id: request.id,
    reference: request.reference,
    player: request.player,
    trigger: request.trigger,
    requestKind: request.kind,
    deadline: deadlineOf(request.deadline),
    isDeadlineSoon: isSoon(request.deadline, at, hours),
    lastCopiedAt: request.lastCopiedAt,
    outdatedTypes: outdatedBy.get(request.id) ?? [],
  }));
}

/**
 * The requests section of the to-do list: one item per request to do, in the order of
 * `requestsToDo` (BKT-17, CL-IHM-16), each referring to its screen; an imported or
 * canceled request never appears. An item is marked "deadline soon" when its game
 * starts less than `display.deadlineSoonHours` after the instant of the read, the
 * deemed start of a game whose time is to be determined counting as its start; it
 * carries when its prompt was last copied and the types of its outdated-prompt warning
 * (TAX-23). The items of the Lot 2 reactions follow, which the list calls only while
 * `lot` is 2 (IHM-20, BKT-18).
 */
export async function requestItems(
  db: Reader,
  lot: Lot,
  reactions: readonly RequestReaction[] = LOT_2_REACTIONS,
): Promise<readonly RequestTodoItem[]> {
  const items = await toDoItems(db);
  const added = lot === LOT_2 ? await Promise.all(reactions.map(async (react) => react(db))) : [];
  return [...items, ...added.flat()];
}

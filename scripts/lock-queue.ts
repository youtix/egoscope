/**
 * A line in which the runs of scripts/with-lock.ts wait for a slot of the lock: first
 * come, first served, on the wrapper's monotonic clock. The mutual exclusion stays `flock`
 * on each slot's lock file; the queue only decides which waiter tries. The heavy scripts
 * and the commit lints (scripts/commit-lint-line.ts) each have a line of their own.
 *
 * - The ticket. Each waiter has one JSON file in the folder of its line beside the lock
 *   files, `egoscope-heavy-queue` for the heavy scripts, named `<pid>-<arrival rounded to
 *   the millisecond>.json`. It holds the waiter's pid, `arrivedAt` (when it first
 *   registered), `polls` (raised at every poll), `polledAt` (when it last polled), `slots`
 *   (the lock files it may take, in its order of trial, or every slot of its line while it
 *   waits for memory, so that no younger run passes it), and its `command` and `cwd`.
 *   The caller names the folder of the line. The owner writes the ticket
 *   whole at every poll, to `<name>.tmp` first, then renames it over the ticket, so that
 *   a reader never sees half a ticket. It registers before its first attempt, and
 *   leaves the line once it holds a slot, or on any other way out of its wait.
 * - The rule. At every poll a waiter reads every ticket, and may try a slot only when
 *   no other ticket that names this slot is older than its own, counting only the
 *   tickets that are live and not frozen. Older means the smaller `arrivedAt`, then the
 *   smaller pid. A ticket whose process is gone is passed over and deleted; one that
 *   has not polled within the wait's limit is deleted; a file that is not a complete
 *   ticket is passed over, and deleted only once the pid of its name is gone.
 * - Progress. The oldest live ticket that names a slot has no older ticket on it, so it
 *   may always try that slot: a slot that frees is tried within one poll by the waiter
 *   whose turn it is. A dead waiter is passed over at once, and a frozen one after the
 *   frozen delay, so that neither stalls the line.
 * - Two waiters register at once. Each writes its own file, so neither overwrites the
 *   other. If one reads the folder before the other's ticket is visible, both may try
 *   the same free slot in the same instant: `flock` lets one in, and the other finds it
 *   busy and waits. The queue never weakens the exclusion; the order of two arrivals
 *   within that instant is either.
 * - A waiter is killed between its registration and its first attempt, with SIGKILL, so
 *   that it removes nothing. Its pid is gone, so the next reader passes over its ticket
 *   and deletes it at once.
 * - A waiter freezes: it is stopped, or hung. It is alive but no longer raises `polls`.
 *   A reader judges this by its own clock alone, never by comparing clocks across
 *   processes: it remembers, for each ticket, the last `polls` it saw and when it saw it
 *   change, a ticket seen for the first time counting as changing then, and passes over
 *   a ticket whose `polls` has not changed for more than the frozen delay, 20 seconds.
 *   A live waiter raises `polls` about once a second, so twenty missed polls mean a
 *   stopped or hung process, and one frozen process costs each newcomer one pause of 20
 *   seconds at most, never the line's progress. When it resumes, its next poll raises
 *   `polls` (and writes its ticket again, with its first arrival, if a reader deleted
 *   it), and it takes its place again.
 * - A pid is reused. The ticket's process looks alive but never polls, so its ticket is
 *   passed over after the frozen delay and deleted after the wait's limit.
 * - A waiter that cannot write its ticket says so once and waits without a place in the
 *   line, still deferring to the older tickets it can read, its wait's start as its
 *   arrival. When it cannot read the folder either, there is no line for it.
 * - The older wrappers write no ticket and read none: they try every second, and only
 *   `flock` keeps them and this one apart, as before the queue.
 * - What a waiter says at a poll, and whether it gives up, also lives here: it names the
 *   holders it knows of, then the runs ahead of it in line and its place, and gives up
 *   on a holder past the limit, whether or not its turn has come. Those behind a waiter
 *   that gives up move up at their next poll, since its ticket is gone.
 *
 * Tests override the frozen delay with EGOSCOPE_LOCK_FROZEN_SECONDS.
 */
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

type Env = Readonly<Record<string, string | undefined>>;
/** A result that is either `T` or the line that says what is wrong. */
type Failing<T> = Readonly<({ ok: true } & T) | { ok: false; error: string }>;
/** The record of the run that holds a slot, which its hold shell writes beside the lock file. */
export type Holder = Readonly<{ pid: number; startedAt: number; command: string; cwd: string }>;
/**
 * What a waiter knows of the run that holds a slot: its live record, or since when the
 * waiter has found the slot busy with no live record, in a row.
 */
export type SlotState = Readonly<{
  lockPath: string;
  holder: Holder | undefined;
  unknownSince: number | undefined;
}>;
type Timing = Readonly<{ now: number; waitStart: number; limitMs: number }>;
/** A waiter's place in the line, as its ticket file holds it. */
export type Ticket = Readonly<{
  pid: number;
  arrivedAt: number;
  polls: number;
  polledAt: number;
  slots: readonly string[];
  command: string;
  cwd: string;
}>;
/** A complete ticket that a reader found: its file's name, and whether its process runs. */
export type FoundTicket = Readonly<{ name: string; ticket: Ticket; alive: boolean }>;
/** What a reader has seen of a ticket: its last `polls`, and when, on its own clock, that changed. */
export type Sighting = Readonly<{ polls: number; changedAt: number }>;
/** How long a ticket may stop polling before it is passed over, and before it is deleted. */
export type Delays = Readonly<{ frozenMs: number; limitMs: number }>;
/** What a waiter knows at one poll: the tickets read, its own, what it has seen, and the time. */
type QueueView = Readonly<{
  found: readonly FoundTicket[];
  own: Ticket;
  sightings: ReadonlyMap<string, Sighting>;
  now: number;
}>;
/** What a waiter may do at one poll. */
type Turn = Readonly<{
  /** The slots it may try now, in its order of trial. */
  mayTry: readonly string[];
  /** The live, unfrozen, older tickets that name at least one of its slots, the oldest first. */
  ahead: readonly Ticket[];
  /** The names of the tickets to delete: their process is gone, or they stopped polling. */
  stale: readonly string[];
  /** What it has now seen of each ticket that is not stale. */
  sightings: ReadonlyMap<string, Sighting>;
}>;
/** A waiter's place in the line, which it keeps until it leaves. */
export type Place = Readonly<{
  /**
   * Writes the ticket for this poll, reads the line, and says what the waiter may try. The
   * ticket names the slots `claimed`, by default those that the waiter may take: claiming
   * another one holds the younger runs back from it, and never lets the waiter try it.
   */
  poll: (now: number, claimed?: readonly string[]) => Turn;
  /** Takes the ticket out of the line; an absent ticket is no error. */
  leave: () => void;
}>;

/** The folder of the heavy line, beside the lock files. */
export const QUEUE_FOLDER = 'egoscope-heavy-queue';
const TICKET_EXTENSION = '.json';
const TEMPORARY_EXTENSION = '.tmp';
const FROZEN_TICKET_SECONDS = 20;
const DEFAULT_LIMIT_SECONDS = 1800;
const MS_PER_SECOND = 1000;
const SECONDS_PER_MINUTE = 60;
const SLOT_RULE =
  'Heavy scripts take turns across worktrees on two slots: a whole-project one takes the first alone, a narrow one either.';
const LIMIT_VARIABLE = 'EGOSCOPE_LOCK_LIMIT_SECONDS';
const FROZEN_VARIABLE = 'EGOSCOPE_LOCK_FROZEN_SECONDS';
// The pid that starts the name of a ticket file or of its temporary file.
const NAME_PID = /^(?<pid>\d+)-/u;

/** Says whether process `pid` still runs, even under another user. */
export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error instanceof Error && 'code' in error && error.code === 'EPERM';
  }
}

/** Reads the seconds of the variable `name`, or `fallback` when it is unset, as milliseconds. */
function readMs(env: Env, name: string, fallback: number): Failing<{ ms: number }> {
  const seconds = Number(env[name] ?? fallback);
  return Number.isFinite(seconds) && seconds > 0
    ? { ok: true, ms: seconds * MS_PER_SECOND }
    : {
        ok: false,
        error: `[lock] ${name} must be a positive number of seconds, not "${String(env[name])}".`,
      };
}

/**
 * The delays of a wait: the limit past which a holder is stuck and a ticket stale, and
 * the frozen delay. Each variable is unset, giving its default, or a finite number of
 * seconds greater than 0; otherwise the error names the first one that is not.
 */
export function readDelays(env: Env): Failing<{ delays: Delays }> {
  const limit = readMs(env, LIMIT_VARIABLE, DEFAULT_LIMIT_SECONDS);
  if (!limit.ok) {
    return limit;
  }
  const frozen = readMs(env, FROZEN_VARIABLE, FROZEN_TICKET_SECONDS);
  return frozen.ok ? { ok: true, delays: { limitMs: limit.ms, frozenMs: frozen.ms } } : frozen;
}

const isText = (value: unknown): value is string => typeof value === 'string';

/** The value that `text` holds in JSON, or undefined when it is not JSON. */
function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

const isNumber = (value: unknown): value is number => typeof value === 'number';

/** The texts of `value`, when it is a list of texts. */
const textsOf = (value: unknown): string[] | undefined =>
  Array.isArray(value) && value.every(isText) ? value : undefined;

type Fields = Partial<Record<keyof Ticket, unknown>>;

/** The numbers of a ticket's fields, when each of them is a number. */
function numbersOf(
  fields: Fields,
): Pick<Ticket, 'pid' | 'arrivedAt' | 'polls' | 'polledAt'> | undefined {
  const { pid, arrivedAt, polls, polledAt } = fields;
  return isNumber(pid) && isNumber(arrivedAt) && isNumber(polls) && isNumber(polledAt)
    ? { pid, arrivedAt, polls, polledAt }
    : undefined;
}

/** Reads a ticket file's text, if it is a complete ticket. */
export function parseTicket(text: string): Ticket | undefined {
  const value = parseJson(text);
  const fields: Fields = typeof value === 'object' && value !== null ? value : {};
  const numbers = numbersOf(fields);
  const slots = textsOf(fields.slots);
  const { command, cwd } = fields;
  return numbers !== undefined && slots !== undefined && isText(command) && isText(cwd)
    ? { ...numbers, slots, command, cwd }
    : undefined;
}

/** Orders two tickets by arrival: the smaller `arrivedAt` first, then the smaller pid. */
const byArrival = (first: Ticket, second: Ticket): number =>
  first.arrivedAt === second.arrivedAt
    ? first.pid - second.pid
    : first.arrivedAt - second.arrivedAt;

/** What a reader has seen of a ticket once it reads `polls` in it at `now`. */
const sight = (seen: Sighting | undefined, polls: number, now: number): Sighting =>
  seen?.polls === polls ? seen : { polls, changedAt: now };

/**
 * Decides, at one poll, which of its slots a waiter may try and who is ahead of it in
 * the line, what it has now seen of each ticket, and which tickets are to be deleted.
 */
export function takeTurn(view: QueueView, delays: Delays): Turn {
  const { own, now } = view;
  const isStale = ({ ticket, alive }: FoundTicket): boolean =>
    !alive || now - ticket.polledAt > delays.limitMs;
  const current = view.found
    .filter((found) => !isStale(found))
    .map((found) => ({
      ...found,
      sighting: sight(view.sightings.get(found.name), found.ticket.polls, now),
    }));
  const ahead = current
    .filter(
      ({ ticket, sighting }) =>
        now - sighting.changedAt <= delays.frozenMs &&
        byArrival(ticket, own) < 0 &&
        ticket.slots.some((slot) => own.slots.includes(slot)),
    )
    .map(({ ticket }) => ticket)
    .toSorted(byArrival);
  return {
    mayTry: own.slots.filter((slot) => ahead.every(({ slots }) => !slots.includes(slot))),
    ahead,
    stale: view.found.filter((found) => isStale(found)).map(({ name }) => name),
    sightings: new Map(current.map(({ name, sighting }) => [name, sighting])),
  };
}

/** Deletes the file at `file`, if it is there. */
function remove(file: string): void {
  try {
    rmSync(file, { force: true });
  } catch {
    // A queue folder that is a file of its own holds no ticket to remove.
  }
}

/** The text of `file`, or nothing when it is gone, such as a ticket deleted meanwhile. */
function readText(file: string): string {
  try {
    return readFileSync(file, 'utf8');
  } catch {
    return '';
  }
}

/**
 * Reads the ticket file `name` of `folder`, if it is a complete ticket. A file that is not
 * one is passed over, and deleted only once the pid that starts its name is gone.
 */
function readEntry(folder: string, name: string): FoundTicket[] {
  const file = path.join(folder, name);
  const ticket = name.endsWith(TICKET_EXTENSION) ? parseTicket(readText(file)) : undefined;
  if (ticket !== undefined) {
    return [{ name, ticket, alive: isAlive(ticket.pid) }];
  }
  const owner = NAME_PID.exec(name)?.groups?.['pid'];
  if (owner !== undefined && !isAlive(Number(owner))) {
    remove(file);
  }
  return [];
}

/** Reads every ticket of the line in `folder`, or nothing when the folder cannot be read. */
function readLine(folder: string): readonly FoundTicket[] {
  try {
    return readdirSync(folder).flatMap((name) => readEntry(folder, name));
  } catch {
    return [];
  }
}

/** Writes `ticket` whole as the file `file` of `folder`; says whether it could. */
function hasWrittenTicket(folder: string, file: string, ticket: Ticket): boolean {
  const temporary = `${file}${TEMPORARY_EXTENSION}`;
  try {
    mkdirSync(folder, { recursive: true });
    writeFileSync(temporary, JSON.stringify(ticket));
    renameSync(temporary, file);
    return true;
  } catch {
    return false;
  }
}

/**
 * Registers a waiter in the line of the lock folder `lockFolder` whose tickets the folder
 * `line.queue` beside the lock files holds, under its arrival: the place it polls at every
 * attempt and leaves once it holds a slot or stops waiting.
 */
export function joinQueue(
  lockFolder: string,
  own: Omit<Ticket, 'polls' | 'polledAt'>,
  line: Delays & Readonly<{ queue: string }>,
): Place {
  const folder = path.join(lockFolder, line.queue);
  const name = `${String(own.pid)}-${String(Math.round(own.arrivedAt))}${TICKET_EXTENSION}`;
  const file = path.join(folder, name);
  let polls = 0;
  let sightings: ReadonlyMap<string, Sighting> = new Map();
  let hasToldUnplaced = false;
  return {
    poll: (now, claimed = own.slots) => {
      const ticket = { ...own, polls, polledAt: now };
      polls += 1;
      const isPlaced = hasWrittenTicket(folder, file, { ...ticket, slots: claimed });
      if (!isPlaced && !hasToldUnplaced) {
        hasToldUnplaced = true;
        console.error(`[lock] Cannot join the queue in ${folder}: waiting without a place in it.`);
      }
      const turn = takeTurn({ found: readLine(folder), own: ticket, sightings, now }, line);
      sightings = turn.sightings;
      for (const staleName of turn.stale) {
        remove(path.join(folder, staleName));
      }
      return turn;
    },
    leave: () => {
      remove(file);
    },
  };
}

/** Formats a duration as minutes and seconds, such as "2m 05s" or "45s". */
export function formatDuration(milliseconds: number): string {
  const totalSeconds = Math.max(0, Math.round(milliseconds / MS_PER_SECOND));
  const minutes = Math.floor(totalSeconds / SECONDS_PER_MINUTE);
  const seconds = String(totalSeconds % SECONDS_PER_MINUTE);
  return minutes === 0 ? `${seconds}s` : `${String(minutes)}m ${seconds.padStart(2, '0')}s`;
}

/**
 * Says whether a waiter gives up on a slot: its known holder has kept it longer than
 * the limit, or, when the holder is unknown, the waiter has found the slot busy with no
 * live record for longer than the limit, in a row. Its own wait does not count.
 */
export function isOverLimit(slot: Omit<SlotState, 'lockPath'>, timing: Timing): boolean {
  const since = slot.holder?.startedAt ?? slot.unknownSince;
  return since !== undefined && timing.now - since > timing.limitMs;
}

/**
 * Since when a waiter has found a slot busy with no live record, in a row, once a poll
 * has read the slot's `holder` and found it `busy` or not, the slot then not tried: a
 * live record starts the count again, and a poll that did not try the slot keeps it.
 */
export function unknownSince(
  previous: number | undefined,
  poll: Readonly<{ holder: Holder | undefined; busy: boolean; now: number }>,
): number | undefined {
  if (poll.holder !== undefined) {
    return undefined;
  }
  return previous ?? (poll.busy ? poll.now : undefined);
}

/**
 * Describes the run that holds the lock at `lockPath`, and for how long it has held
 * it as of `now`. With no live holder on record, the lock is held by a process that
 * a finished command left behind, which inherited the lock from it.
 */
export function describeHolder(holder: Holder | undefined, now: number, lockPath: string): string {
  return holder === undefined
    ? `a process that an earlier command left running in the background, which still holds the lock (find it with \`fuser -v ${lockPath}\`)`
    : `"${holder.command}" in ${holder.cwd} (pid ${String(holder.pid)}), which has held the lock for ${formatDuration(now - holder.startedAt)}`;
}

/** Names the runs ahead of a waiter in line, the first of them in full: none when it is first. */
function describeAhead(ahead: readonly Ticket[], now: number): string[] {
  const [first] = ahead;
  if (first === undefined) {
    return [];
  }
  const run = `"${first.command}" in ${first.cwd} (pid ${String(first.pid)}), which has waited ${formatDuration(now - first.arrivedAt)}`;
  const runs =
    ahead.length === 1
      ? 'the run ahead in line,'
      : `the ${String(ahead.length)} runs ahead in line, the first`;
  return [`${runs} ${run}`];
}

/**
 * Returns what to tell a waiter now, and whether it must give up: as soon as the
 * holder of one of the slots it may take is over the limit, each slot on its own. It
 * names the holders it knows of, then the runs ahead of it in line and its place.
 */
export function checkWait(
  slots: readonly SlotState[],
  ahead: readonly Ticket[],
  timing: Timing,
): Readonly<{ giveUp: boolean; message: string }> {
  const describe = ({ holder, lockPath }: SlotState): string =>
    describeHolder(holder, timing.now, lockPath);
  const waited = formatDuration(timing.now - timing.waitStart);
  const stuck = slots.find((slot) => isOverLimit(slot, timing));
  if (stuck !== undefined) {
    return {
      giveUp: true,
      message: `[lock] Gave up after waiting ${waited}: ${describe(stuck)}, more than the ${formatDuration(timing.limitMs)} limit (${stuck.lockPath}). If that run is stuck, stop it, then run this command again.`,
    };
  }
  const known = slots.filter(
    (slot) => slot.holder !== undefined || slot.unknownSince !== undefined,
  );
  const awaited = [...known.map((slot) => describe(slot)), ...describeAhead(ahead, timing.now)];
  const place = ahead.length === 0 ? '' : `number ${String(ahead.length + 1)} in line, `;
  return {
    giveUp: false,
    message: `[lock] Waiting for ${awaited.join(', and for ')}; ${place}waited ${waited} so far. ${SLOT_RULE}`,
  };
}

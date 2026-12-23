/**
 * Runs a heavy command (type check, lint, tests, build, knip) under a lock with two
 * slots that every worktree of this clone shares, so the agents on one machine take
 * turns, and the pre-commit hook's lint on slots of its own:
 *
 *   bun scripts/with-lock.ts [--commit-lint] <command> [arguments...]
 *
 * - Slot 1 is `egoscope-heavy.lock` and slot 2 `egoscope-heavy-2.lock`, in the shared
 *   git directory (`git rev-parse --git-common-dir`); the `.json` file beside each,
 *   `egoscope-heavy.lock.json` and `egoscope-heavy-2.lock.json`, says who holds it.
 *   Slot 1 keeps the protocol of the older wrapper, which knows that slot alone, so
 *   an older wrapper and this one exclude each other there.
 * - A whole-project command takes slot 1 only. A narrow command (an eslint run with
 *   paths, as scripts/command-scope.ts decides; every Vitest run is whole-project)
 *   takes whichever slot is free, trying slot 2 first, and when both are busy it waits
 *   and takes the first that frees. So one whole-project command runs at a time, with
 *   at most one narrow command beside it, or two narrow commands run together.
 * - The first command of a line starts whatever the memory; any other, of either line,
 *   starts only while the machine has room for it (scripts/memory-admission.ts). Until then
 *   it tries no slot, says that it waits for memory, and its ticket names every slot of its
 *   line, so that no younger run passes it.
 * - Waiters take their turn in arrival order (scripts/lock-queue.ts). Each has a ticket,
 *   a file in `egoscope-heavy-queue` beside the lock files that it rewrites at every
 *   poll, and tries a slot only when no older live ticket names it. A ticket that has
 *   not polled for 20 seconds is frozen and passed over. The older wrappers write no
 *   ticket and read none: they stay outside the line, and `flock` alone keeps them and
 *   this one apart, as before.
 * - The command holds its slot itself, on a file descriptor it inherits, so the
 *   slot stays taken as long as the command (and anything it leaves running), even
 *   when this wrapper is killed. The wrapper catches SIGINT, SIGTERM and SIGHUP from
 *   its first instant: it passes them on to the command and waits for the command to
 *   end, and one that comes before the command has started ends the run without
 *   starting it, with status 128 plus the signal's number.
 * - Once it holds its slot, the command runs under a memory ceiling of its own wherever
 *   `systemd-run --user --scope` works (scripts/memory-ceiling.ts): half of the installed
 *   memory for a whole-project command, a quarter for a narrow one, without swap. A
 *   probe finds the ceiling once per run, before the wait; where it fails, the command
 *   runs without one, and the run says so, where `systemd-run` is missing only with
 *   EGOSCOPE_LOCK_VERBOSE=1, which also prints the ceiling. A command that the system
 *   ends with SIGKILL under its ceiling stops with status 137 and a line that says so.
 * - The command's exit code is passed on untouched: whether the slot was free
 *   travels on a pipe of its own, so no exit code makes the command run again. The one
 *   exception: under a ceiling, a program that cannot be found ends with the status 1
 *   of `systemd-run`, which reports it, instead of 127.
 * - `--commit-lint`, as the first argument only, makes the run a commit lint, a class of
 *   its own (scripts/commit-lint-line.ts): its own slots, one per 5 GiB of installed
 *   memory and at least one, and its own line, under the ceiling of a narrow command. It
 *   never reads, waits for or holds a heavy slot or the heavy line, and no heavy run reads
 *   its files, except that each counts the memory that the other's commands may take. It
 *   gives up once it has waited five minutes, with status 75 and a sentence that says the
 *   machine is busy or short of memory, so that the commit fails with a reason; it never skips
 *   the lint, and runs it directly wherever a heavy command runs without the lock.
 * - CI never locks, in either class, and neither does a command started by a run that
 *   already holds a slot, whichever it is: `bun run gate` takes slot 1 once for all its
 *   steps. A commit lint started inside a heavy slot still takes a commit slot, and runs
 *   directly only inside a commit slot, whose hold shell sets EGOSCOPE_LOCK_HELD to
 *   `commit-lint` instead of `1`. A nested run neither probes nor runs under a ceiling: it
 *   stays in the scope of its starter.
 * - On Linux, a run that locks first raises its own out-of-memory kill priority to 800,
 *   raised only (scripts/kill-priority.ts), so that the probe, the hold shell and the
 *   command inherit it, and the system, when memory runs out, ends one of them before a
 *   desktop application or the program that drives the agents. Where the priority cannot
 *   be read or raised, nothing changes and nothing is printed.
 * - A heavy waiter says its place in line, whom it waits for, the holder of every slot it may
 *   take and the runs ahead of it, and for how long, and gives up as soon as one holder
 *   has held its slot for more than 30 minutes. A holder with no live record is judged
 *   from the first of the attempts in a row that found its slot busy, never by the
 *   waiter's own wait. While it waits for memory, it watches both slots. A slot whose lock file cannot be used is passed over, and only
 *   when no slot that the command may take can be used does it run without the lock.
 * - Watch, UI and dev-server modes are refused: they would hold a slot until stopped.
 *
 * Tests override the lock folder, the limit and the frozen delay with EGOSCOPE_LOCK_DIR,
 * EGOSCOPE_LOCK_LIMIT_SECONDS and EGOSCOPE_LOCK_FROZEN_SECONDS, the number of commit slots
 * and the commit lint's wait limit with EGOSCOPE_LOCK_COMMIT_SLOTS and
 * EGOSCOPE_LOCK_COMMIT_WAIT_SECONDS, the file of the kill priority with
 * EGOSCOPE_LOCK_OOM_FILE, and the folder of the system's memory files with
 * EGOSCOPE_LOCK_SYSTEM_ROOT.
 */
import { spawn, spawnSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import { Socket } from 'node:net';
import { totalmem } from 'node:os';
import path from 'node:path';
import { setImmediate as nextTurn, setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

import { commandScope } from './command-scope';
import { COMMIT_LINT_FLAG, COMMIT_LINT_HELD, commitLine } from './commit-lint-line';
import { raiseKillPriority } from './kill-priority';
import { readRecord, viewSlots } from './lock-holder';
import { checkWait, formatDuration, joinQueue, QUEUE_FOLDER, readDelays } from './lock-queue';
import { admissionOf, describeShortage } from './memory-admission';
import { commandLine, killNotice, startCeiling } from './memory-ceiling';
import { catchSignals, endOf, runUnlocked } from './signal-relay';
import { watchMode } from './watch-mode';

import type { Line, LineRule } from './commit-lint-line';
import type { Waiting } from './lock-holder';
import type { Place, SlotState, Ticket } from './lock-queue';
import type { Shortage } from './memory-admission';
import type { Limit } from './memory-ceiling';
import type { Command, Relay } from './signal-relay';
import type { ChildProcess, StdioOptions } from 'node:child_process';

export { parseHolder } from './lock-holder';

type Env = Readonly<Record<string, string | undefined>>;
/** What came of one slot at one poll: the line may have kept the run from trying it. */
type Trial = Readonly<{ state: 'held' | 'busy' | 'unlockable' | 'deferred'; code: number }>;
/**
 * A run's wait: the slots it may take, in order, every slot of its line, since when, its
 * signals, its place in line, the memory ceiling of its command, how it asks for memory and
 * the rule of its line.
 */
type Wait = Readonly<{
  folder: string;
  lockPaths: readonly string[];
  everySlot: readonly string[];
  waitStart: number;
  limitMs: number;
  relay: Relay;
  place: Place;
  limit: Limit;
  admit: ReturnType<typeof admissionOf>;
  rule: LineRule;
}>;

const HELD = 'EGOSCOPE_LOCK_HELD';
const VERBOSE = 'EGOSCOPE_LOCK_VERBOSE';
const SLOT_1 = 'egoscope-heavy.lock';
const SLOT_2 = 'egoscope-heavy-2.lock';
const HEAVY_SLOTS = [SLOT_1, SLOT_2];
const CI_OFF_VALUES: ReadonlySet<string> = new Set(['', '0', 'false']);
// The hold shell first waits for the wrapper's go-ahead, a line on descriptor 3, and
// ends without one (see letRun).
const GO_AHEAD = 'read -r go <&3 || exit 1';
// The shell that runs the command under the lock. It opens the lock file on
// descriptor 9 and tries once to lock it (flock exits with 1 when another run holds
// it). It then reports "busy" on descriptor 3, or records the holder, reports "held"
// and becomes the command, which keeps descriptor 9 and so holds the lock itself. The
// record goes to a file named with the shell's pid, renamed over the record, so that a
// reader finds the old record or the new one, never an empty one.
const HOLD_SCRIPT = [
  GO_AHEAD,
  'exec 9>>"$1" || exit 1',
  'flock --nonblock 9',
  'case $? in 0) ;; 1) printf busy >&3; exit 0 ;; *) exit 1 ;; esac',
  'printf \'{"pid":%s,%s\' "$$" "$3" > "$2.$$" && mv -f "$2.$$" "$2"',
  'printf held >&3 || exit 1',
  'exec 3>&-',
  'shift 3',
  'exec "$@"',
].join('\n');
// Bun makes descriptor 3 a socket, which carries the go-ahead and the lock's reply.
const SHELL_STDIO: StdioOptions = ['inherit', 'inherit', 'inherit', 'pipe'];
const POLL_MS = 1000;
// A waiter reports on its first poll, then about every 30 seconds.
const POLLS_PER_REPORT = 30;
const DEFERRED: Trial = { state: 'deferred', code: 0 };
const EXIT_USAGE = 2;
// A heavy run that gives up ends with 1; any value of EGOSCOPE_LOCK_HELD means held.
const HEAVY_RULE: LineRule = { held: '1', check: checkWait, giveUpStatus: 1 };

/**
 * The time in milliseconds, on a monotonic clock that no change of the system clock
 * moves, so that none lengthens or cuts a wait short. `performance.now()` counts from
 * the start of this process; adding `performance.timeOrigin`, the Unix time of that
 * start, puts the times of all runs on one scale, which the holder record needs: a
 * waiter tells from it how long the holder has held the lock.
 */
const monotonicNow = (): number => performance.timeOrigin + performance.now();

/**
 * Says whether a run with this environment takes the lock: never in CI, never twice. A
 * commit lint (`isCommitLint`) inside a heavy slot still takes a commit slot.
 */
export function shouldLock(env: Env, isCommitLint = false): boolean {
  const isCi = !CI_OFF_VALUES.has(env['CI'] ?? '');
  const held = env[HELD];
  return !isCi && (held === undefined || (isCommitLint && held !== COMMIT_LINT_HELD));
}

/**
 * Lets the shell `child` become the command, unless a termination signal has come,
 * and waits for it to end; resolves to its exit code, or to the run's status when a
 * signal came first. From the go-ahead on, signals are passed on to the shell. Bun's
 * `spawn()` can return after the shell has run for milliseconds, and Bun calls the
 * listeners of the signals caught meanwhile later still, so the shell waits for the
 * go-ahead; without it, the shell ends at once.
 */
async function letRun(child: ChildProcess, program: string, relay: Relay): Promise<number> {
  const ended = endOf(child, program);
  // Bun calls the listeners of the signals caught so far before this callback.
  await nextTurn();
  const stopStatus = relay.stopStatus();
  const pipe = child.stdio[3];
  if (stopStatus === undefined && pipe instanceof Socket) {
    relay.forwardTo(child);
    // A shell that ends before it has read the go-ahead resets the pipe.
    pipe.on('error', () => undefined).write('go\n');
  } else {
    pipe?.destroy();
  }
  return stopStatus ?? (await ended);
}

/**
 * Says so when `child`, the command, ends by SIGKILL under the memory ceiling of `limit`:
 * the end by a signal comes from the command's own exit, never from its status, which a
 * command may also give itself.
 */
function reportKill(child: ChildProcess, limit: Limit): void {
  child.on('exit', (_code, signal) => {
    const notice = signal === 'SIGKILL' ? killNotice(limit) : undefined;
    if (notice !== undefined) {
      console.error(notice);
    }
  });
}

function lockFolder(env: Env): string | undefined {
  const override = env['EGOSCOPE_LOCK_DIR'];
  if (override !== undefined && override !== '') {
    return override;
  }
  const git = spawnSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], {
    encoding: 'utf8',
  });
  return git.status === 0 ? git.stdout.trim() : undefined;
}

/**
 * Tries once to take the lock at `lockPath` and, if it is free, leaves the line and
 * runs the command under it. The state comes from the lock pipe alone, never from an
 * exit code.
 */
async function attempt(command: Command, lockPath: string, wait: Wait): Promise<Trial> {
  const infoPath = `${lockPath}.json`;
  const record = JSON.stringify({
    startedAt: monotonicNow(),
    command: command.join(' '),
    cwd: process.cwd(),
  });
  const holdArgs = ['-c', HOLD_SCRIPT, 'sh', lockPath, infoPath, record.slice(1)];
  const line = commandLine(wait.limit, command, process.env['NODE_OPTIONS']);
  // Under a ceiling, the shell becomes `systemd-run`, which becomes the command.
  const child = spawn('sh', [...holdArgs, ...line], {
    stdio: SHELL_STDIO,
    env: { ...process.env, [HELD]: wait.rule.held },
  });
  reportKill(child, wait.limit);
  const pipe = child.stdio[3];
  let reply = '';
  pipe?.on('data', (chunk: Buffer) => {
    reply += chunk.toString();
    const waited = monotonicNow() - wait.waitStart;
    if (reply === 'held') {
      // Before the command works, so that its run keeps nobody waiting in line.
      wait.place.leave();
    }
    if (reply === 'held' && waited >= POLL_MS) {
      console.error(`[lock] Got the lock after waiting ${formatDuration(waited)}.`);
    }
  });
  // Bun can report the exit before the message on the pipe, so the reply counts
  // once the pipe has closed. When sh cannot start, Bun gives no pipe at all.
  const pipeClosed = new Promise((resolve) => {
    if (pipe) {
      pipe.on('close', resolve);
    } else {
      resolve(undefined);
    }
  });
  const code = await letRun(child, command[0], wait.relay);
  await pipeClosed;
  if (reply === 'held' && child.pid !== undefined && readRecord(infoPath)?.pid === child.pid) {
    rmSync(infoPath, { force: true });
  }
  return { state: reply === 'held' || reply === 'busy' ? reply : 'unlockable', code };
}

/**
 * Tries once each slot of the wait that its turn in line lets it try, in order, and
 * settles the run: the command's exit code if it ran on one, or the run's status if the
 * wrapper was told to stop. Otherwise it returns the slots for which the run waits, those
 * that another run holds and those that it may not try yet, or nothing when no slot's
 * lock file is usable: an unusable slot is passed over while another one may be taken.
 */
async function tryEach(
  command: Command,
  wait: Wait,
  mayTry: readonly string[],
): Promise<number | readonly Waiting[] | undefined> {
  const waiting: Waiting[] = [];
  for (const lockPath of wait.lockPaths) {
    const isTurn = mayTry.includes(path.basename(lockPath));
    const { state, code } = isTurn ? await attempt(command, lockPath, wait) : DEFERRED;
    if (state === 'held') {
      return code;
    }
    const stopStatus = wait.relay.stopStatus();
    if (stopStatus !== undefined) {
      return stopStatus;
    }
    if (state !== 'unlockable') {
      waiting.push({ lockPath, busy: state === 'busy' });
    }
  }
  return waiting.length > 0 ? waiting : undefined;
}

/**
 * The slots that a waiter views after a poll: those it `tried`, or every slot of its line
 * while it waits for memory, since the holder of any of them may be the one it waits for.
 */
const viewed = (
  { folder, everySlot }: Wait,
  tried: readonly Waiting[],
  shortage: Shortage | undefined,
): readonly Waiting[] =>
  shortage === undefined
    ? tried
    : everySlot.map((slot) => ({ lockPath: path.join(folder, slot), busy: false }));

/**
 * Judges a wait after a poll by the rule of its line, prints what the waiter says when the
 * poll is one of a report or when it gives up, and says whether it does.
 */
function hasGivenUp(
  wait: Wait,
  slots: readonly SlotState[],
  poll: Readonly<{ count: number; ahead: readonly Ticket[]; shortage: Shortage | undefined }>,
): boolean {
  const { count, ahead, shortage } = poll;
  const now = monotonicNow();
  const { giveUp, message } = wait.rule.check(slots, ahead, { ...wait, now, shortage });
  const isShort = !giveUp && shortage !== undefined;
  if (giveUp || count % POLLS_PER_REPORT === 0) {
    console.error(isShort ? describeShortage(shortage, now - wait.waitStart) : message);
  }
  return giveUp;
}

/**
 * Waits in line for a slot and runs the command on the first one it takes. Resolves to
 * the command's exit code, to its line's status when the run gives up, to the run's status when it is
 * told to stop, or to undefined when no slot's lock file is usable. While the machine is
 * short of memory it tries no slot, and while it waits for that memory, its ticket claims
 * every slot of its line.
 */
async function waitInLine(command: Command, wait: Wait): Promise<number | undefined> {
  let slots: readonly SlotState[] = [];
  let shortage: Shortage | undefined;
  for (let count = 0; ; count += 1) {
    const claimed = shortage === undefined ? undefined : wait.everySlot;
    const turn = wait.place.poll(monotonicNow(), claimed);
    const admission = wait.admit(turn.mayTry);
    shortage = admission.shortage;
    const tried = await tryEach(command, wait, admission.mayTry);
    if (typeof tried !== 'object') {
      return tried;
    }
    slots = viewSlots(viewed(wait, tried, shortage), slots, monotonicNow());
    if (hasGivenUp(wait, slots, { count, ahead: turn.ahead, shortage })) {
      return wait.rule.giveUpStatus;
    }
    // A termination signal cuts the pause short, and the next poll ends the run.
    await Promise.allSettled([sleep(POLL_MS, undefined, { signal: wait.relay.stopped })]);
  }
}

/**
 * The line that a run of `argv` waits in: the commit line for a commit lint, the heavy
 * line otherwise, with the slots that its kind of command may take; or the line that
 * says which setting is wrong.
 */
function lineOf(argv: Command, isCommitLint: boolean): ReturnType<typeof commitLine> {
  const settings = readDelays(process.env);
  if (!settings.ok) {
    return settings;
  }
  if (isCommitLint) {
    return commitLine(process.env, totalmem(), settings.delays);
  }
  const scope = commandScope(argv, process.cwd());
  const slots = scope === 'narrow' ? [SLOT_2, SLOT_1] : [SLOT_1];
  const line = { slots, everySlot: HEAVY_SLOTS, queue: QUEUE_FOLDER, scope, rule: HEAVY_RULE };
  return { ok: true, line: { ...line, delays: settings.delays } };
}

/**
 * Joins the line of the lock folder `folder`, waits for a slot and runs the command,
 * and leaves the line on every way out of the wait; runs the command without the lock
 * when no slot's lock file is usable. The memory ceiling, found by a probe that prints
 * its line, follows the line's kind of command, as its slots do.
 */
async function waitAndRun(
  argv: Command,
  relay: Relay,
  { folder, slots, everySlot, queue, scope, delays, rule }: Line & Readonly<{ folder: string }>,
): Promise<number> {
  const limit = startCeiling(scope, process.env[VERBOSE] === '1');
  const waitStart = monotonicNow();
  const command = argv.join(' ');
  const own = { pid: process.pid, arrivedAt: waitStart, slots, command, cwd: process.cwd() };
  const place = joinQueue(folder, own, { ...delays, queue });
  const lockPaths = slots.map((slot) => path.join(folder, slot));
  const wait = {
    folder,
    lockPaths,
    everySlot,
    waitStart,
    limitMs: delays.limitMs,
    relay,
    place,
    limit,
    admit: admissionOf(
      limit,
      { scope, everySlot, installedBytes: totalmem(), folder },
      process.env,
    ),
    rule,
  };
  let code: number | undefined;
  try {
    code = await waitInLine(argv, wait);
  } finally {
    place.leave();
  }
  if (code !== undefined) {
    return code;
  }
  console.error(`[lock] Cannot lock ${lockPaths.join(' or ')}: running without the shared lock.`);
  return runUnlocked(argv, relay);
}

/**
 * Runs the command under the lock, once its settings are valid and the lock can be used,
 * after raising its kill priority, which every process it starts inherits.
 */
async function lockAndRun(argv: Command, relay: Relay, isCommitLint: boolean): Promise<number> {
  raiseKillPriority(process.env);
  const settings = lineOf(argv, isCommitLint);
  if (!settings.ok) {
    console.error(settings.error);
    return EXIT_USAGE;
  }
  const folder = lockFolder(process.env);
  const hasFlock = spawnSync('flock', ['--version']).status === 0;
  if (folder === undefined || !hasFlock) {
    console.error('[lock] No git directory or no flock here: running without the shared lock.');
    return runUnlocked(argv, relay);
  }
  return waitAndRun(argv, relay, { folder, ...settings.line });
}

/** Says whether the command line names a program to run. */
const isCommand = (argv: readonly string[]): argv is Command => argv.length > 0;

async function main(words: readonly string[], relay: Relay): Promise<number> {
  const isCommitLint = words[0] === COMMIT_LINT_FLAG;
  const argv = isCommitLint ? words.slice(1) : words;
  if (!isCommand(argv)) {
    console.error(
      '[lock] Usage: bun scripts/with-lock.ts [--commit-lint] <command> [arguments...]',
    );
    return EXIT_USAGE;
  }
  const watching = watchMode(argv);
  if (watching !== undefined) {
    console.error(
      `[lock] Refusing ${watching}: a watch, UI or dev-server mode runs until stopped, so it would hold the shared lock and stall every other worktree. Run it without this wrapper (for example \`bun x vitest\`), or as a single run (\`vitest run\`).`,
    );
    return EXIT_USAGE;
  }
  return shouldLock(process.env, isCommitLint)
    ? lockAndRun(argv, relay, isCommitLint)
    : runUnlocked(argv, relay);
}

if (
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  // Before anything else, so that no process starts before the signals are caught.
  const relay = catchSignals();
  process.exitCode = await main(process.argv.slice(2), relay);
}

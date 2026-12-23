import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { totalmem } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

import { describe, expect, it } from 'vitest';

import {
  commitLine,
  commitRule,
  commitSlotCount,
  readSlotCount,
  readWaitLimit,
} from './commit-lint-line';
import { shouldLock } from './with-lock';
import {
  COMMIT_LOCK,
  COMMIT_LOCK_2,
  COMMIT_QUEUE,
  holdLikeOlderWrapper,
  isLocked,
  LOCK,
  LOCK_2,
  lockFolder,
  narrowCommands,
  queueFiles,
  SCRIPT,
  start,
  ticketOf,
  until,
  untilHeld,
  untilWaiting,
  whole,
  withLock,
} from './with-lock-test-support';

import type { SlotState, Ticket } from './lock-queue';

// Each wrapper test starts the wrapper, a Bun process, up to four times, and some wait
// for a slot for several seconds.
const WRAPPER_TEST_TIMEOUT_MS = 30_000;
// The installed memory of the build machine (`MemTotal` 16,128,380 kB).
const MACHINE = 16_515_461_120;
const FLAG = '--commit-lint';
const SLOTS_VARIABLE = 'EGOSCOPE_LOCK_COMMIT_SLOTS';
const WAIT_VARIABLE = 'EGOSCOPE_LOCK_COMMIT_WAIT_SECONDS';
const ONE_SLOT = { [SLOTS_VARIABLE]: '1' };
// How long the holder of the give-up test keeps the slot: past the 2-second limit and the
// poll that follows it, so that without the limit the waiter takes the freed slot.
const HOLD_PAST_LIMIT_MS = 5000;
const SHORT_WAIT = { [WAIT_VARIABLE]: '2' };
const GIVE_UP_AFTER_2S =
  "[lock] The machine is busy: this commit's lint waited more than 2s for a commit lint slot (1 on this machine), so nothing was committed; commit again in a few minutes.";
const HOLDER = { pid: 4242, startedAt: -15_000, command: 'eslint src/a.ts', cwd: '/work/tree' };
const TICKET: Ticket = {
  pid: 4343,
  arrivedAt: -5000,
  polls: 3,
  polledAt: 0,
  slots: [COMMIT_LOCK],
  command: 'eslint src/b.ts',
  cwd: '/work/other',
};
const WAITING_RULE =
  'Commit lints take turns across worktrees on 3 slots of their own, beside the heavy scripts.';
const HELD_SLOT: SlotState = { lockPath: '/git/x.lock', holder: HOLDER, unknownSince: undefined };
const UNKNOWN_SLOT: SlotState = { lockPath: '/git/y.lock', holder: undefined, unknownSince: -1 };
const FREE_SLOT: SlotState = {
  lockPath: '/git/z.lock',
  holder: undefined,
  unknownSince: undefined,
};
const DELAYS = { frozenMs: 20_000, limitMs: 1_800_000 };

// The ceiling of a narrow command on this machine, and the heap of its Node processes.
const quarter = Math.floor(totalmem() / 4);
const heap = Math.min(Math.floor(quarter / 2 ** 20), 4096);
const scopeFlags = `--user --scope -q -p MemoryMax=${String(quarter)} -p MemorySwapMax=0 -p OOMPolicy=kill -E NODE_OPTIONS=--max-old-space-size=${String(heap)} --`;

/** The last line of an error output. */
const lastLine = (stderr: string): string | undefined => stderr.trimEnd().split('\n').at(-1);

/**
 * Resolves once the command of `run` has created `started`, or once `run` has ended
 * without it, so that a test then judges by its assertions which slot the run took.
 */
async function untilStarted(run: ReturnType<typeof start>, started: string): Promise<void> {
  await until(() => existsSync(started) || run.child.exitCode !== null);
}

describe('the commit lint line', () => {
  it.each([
    [0, 1],
    [4_294_967_296, 1],
    [5_368_709_119, 1],
    [5_368_709_120, 1],
    [10_737_418_239, 1],
    [10_737_418_240, 2],
    [16_515_461_120, 3],
    [34_359_738_368, 6],
    [68_719_476_736, 12],
  ])('counts on %i bytes of memory %i commit slots', (bytes, count) => {
    expect(commitSlotCount(bytes)).toBe(count);
    expect(readSlotCount({}, bytes)).toStrictEqual({ ok: true, count });
  });

  it.each([0, 68_719_476_736])('takes the override 1 on %i bytes of memory', (bytes) => {
    expect(readSlotCount(ONE_SLOT, bytes)).toStrictEqual({ ok: true, count: 1 });
  });

  it.each(['0', '-1', '1.5', 'two', '', ' 2', '2 '])(
    'refuses %j commit slots with one line',
    (value) => {
      expect(readSlotCount({ [SLOTS_VARIABLE]: value }, MACHINE)).toStrictEqual({
        ok: false,
        error: `[lock] EGOSCOPE_LOCK_COMMIT_SLOTS must be a positive whole number, not "${value}".`,
      });
    },
  );

  it.each([
    [undefined, 300_000],
    ['2', 2000],
    ['0.5', 500],
  ])('waits %j seconds as %i ms', (value, ms) => {
    expect(readWaitLimit({ [WAIT_VARIABLE]: value })).toStrictEqual({ ok: true, ms });
  });

  it.each(['', 'abc', '0', '-5', 'Infinity'])('refuses a wait of %j seconds', (value) => {
    expect(readWaitLimit({ [WAIT_VARIABLE]: value })).toStrictEqual({
      ok: false,
      error: `[lock] EGOSCOPE_LOCK_COMMIT_WAIT_SECONDS must be a positive number of seconds, not "${value}".`,
    });
  });

  it('builds the line of every commit slot, with its own wait limit and the frozen delay', () => {
    const built = commitLine({}, MACHINE, DELAYS);

    expect(built).toMatchObject({
      ok: true,
      line: {
        slots: [COMMIT_LOCK, COMMIT_LOCK_2, 'egoscope-commit-lint-3.lock'],
        queue: COMMIT_QUEUE,
        scope: 'narrow',
        delays: { frozenMs: 20_000, limitMs: 300_000 },
        rule: { held: 'commit-lint', giveUpStatus: 75 },
      },
    });
  });

  it.each([
    [
      { [SLOTS_VARIABLE]: 'two' },
      'EGOSCOPE_LOCK_COMMIT_SLOTS must be a positive whole number, not "two".',
    ],
    [
      { [WAIT_VARIABLE]: 'abc' },
      'EGOSCOPE_LOCK_COMMIT_WAIT_SECONDS must be a positive number of seconds, not "abc".',
    ],
  ])('refuses the line with %o', (env, error) => {
    expect(commitLine(env, MACHINE, DELAYS)).toStrictEqual({ ok: false, error: `[lock] ${error}` });
  });

  it('names each known holder by its worktree, pid and time held, then its place', () => {
    const { check } = commitRule(3);

    const verdict = check([HELD_SLOT, FREE_SLOT, UNKNOWN_SLOT], [TICKET], {
      now: 30_000,
      waitStart: 0,
      limitMs: 300_000,
    });

    expect(verdict).toStrictEqual({
      giveUp: false,
      message: `[lock] Waiting for a commit lint slot, held by /work/tree (pid 4242) for 45s, and by a process that an earlier lint left running (find it with \`fuser -v /git/y.lock\`); number 2 in line, waited 30s so far. ${WAITING_RULE}`,
    });
  });

  it('says only its wait when it knows no holder and no run is ahead, on one slot', () => {
    const verdict = commitRule(1).check([FREE_SLOT], [], { now: 0, waitStart: 0, limitMs: 1 });

    expect(verdict).toStrictEqual({
      giveUp: false,
      message:
        '[lock] Waiting for a commit lint slot; waited 0s so far. Commit lints take turns across worktrees on 1 slot of their own, beside the heavy scripts.',
    });
  });

  it.each([
    [300_000, false],
    [300_001, true],
  ])('after a wait of %i ms gives up: %s', (now, giveUp) => {
    const verdict = commitRule(3).check([HELD_SLOT], [], { now, waitStart: 0, limitMs: 300_000 });

    expect(verdict.giveUp).toBe(giveUp);
    expect(verdict.message.startsWith('[lock] The machine is busy')).toBe(giveUp);
  });

  it('gives up with one sentence that names the limit and the number of slots', () => {
    const verdict = commitRule(3).check([], [], { now: 400_000, waitStart: 0, limitMs: 300_000 });

    expect(verdict.message).toBe(
      "[lock] The machine is busy: this commit's lint waited more than 5m 00s for a commit lint slot (3 on this machine), so nothing was committed; commit again in a few minutes.",
    );
  });

  it.each([
    [2_000_000_000, '0.93 GiB'],
    [500_000_000, '0.00 GiB'],
  ])(
    'gives up with a sentence that names its need and what is left of %i bytes, when short of memory',
    (availableBytes, left) => {
      const shortage = {
        availableBytes,
        reservedBytes: 1_000_000_000,
        runningCount: 1,
        neededBytes: 2_752_576_853,
      };
      const timing = { now: 300_001, waitStart: 0, limitMs: 300_000, shortage };

      expect(commitRule(3).check([HELD_SLOT], [], timing)).toStrictEqual({
        giveUp: true,
        message: `[lock] The machine is short of memory: this commit's lint waited more than 5m 00s and needs 2.56 GiB, with ${left} left, so nothing was committed; commit again in a few minutes.`,
      });
    },
  );

  it('does not give up on a holder past the heavy limit while its own wait is short', () => {
    const old = { ...HELD_SLOT, holder: { ...HOLDER, startedAt: -3_600_000 } };

    expect(commitRule(3).check([old], [], { now: 1000, waitStart: 0, limitMs: 2000 }).giveUp).toBe(
      false,
    );
  });

  it.each([
    [{}, true, true],
    [{ EGOSCOPE_LOCK_HELD: '1' }, true, true],
    [{ EGOSCOPE_LOCK_HELD: 'commit-lint' }, true, false],
    [{ CI: 'true' }, true, false],
    [{ CI: 'true', EGOSCOPE_LOCK_HELD: '1' }, true, false],
    [{ EGOSCOPE_LOCK_HELD: 'commit-lint' }, false, false],
  ])('decides whether %o locks, for a commit lint %s: %s', (env, isCommitLint, expected) => {
    expect(shouldLock(env, isCommitLint)).toBe(expected);
  });
});

describe('the commit lint line of the lock wrapper', { timeout: WRAPPER_TEST_TIMEOUT_MS }, () => {
  const narrow = narrowCommands();

  it('serves its runs in arrival order in a line of its own, which names only the commit slots', async () => {
    const folder = lockFolder();
    const order = path.join(folder, 'order');
    const holder = await holdLikeOlderWrapper(folder, COMMIT_LOCK);
    const first = start([FLAG, ...whole('echo A >> "$1"', order)], folder, ONE_SLOT);
    await untilWaiting(first);
    const second = start([FLAG, ...whole('echo B >> "$1"', order)], folder, ONE_SLOT);
    await untilWaiting(second);

    const tickets = [ticketOf(folder, first, COMMIT_QUEUE), ticketOf(folder, second, COMMIT_QUEUE)];
    const heavyLine = queueFiles(folder);
    holder.stdin.end();
    const outcomes = await Promise.all([first.outcome, second.outcome]);

    expect(tickets.map((ticket) => ticket?.slots)).toStrictEqual([[COMMIT_LOCK], [COMMIT_LOCK]]);
    expect(heavyLine).toStrictEqual([]);
    expect(outcomes.map(({ code }) => code)).toStrictEqual([0, 0]);
    expect(readFileSync(order, 'utf8')).toBe('A\nB\n');
    expect(queueFiles(folder, COMMIT_QUEUE)).toStrictEqual([]);
  });

  it('runs two commit lints together on two slots, and makes a third wait for both', async () => {
    const folder = lockFolder();
    const twoSlots = { [SLOTS_VARIABLE]: '2' };
    const first = start([FLAG, ...whole('cat > /dev/null')], folder, twoSlots);
    await untilHeld(folder, COMMIT_LOCK);
    const second = start([FLAG, ...whole('cat > /dev/null')], folder, twoSlots);
    await untilHeld(folder, COMMIT_LOCK_2);
    const third = start([FLAG, ...whole('exit 6')], folder, twoSlots);
    await untilWaiting(third);

    const held = [isLocked(folder, COMMIT_LOCK), isLocked(folder, COMMIT_LOCK_2)];
    const ticket = ticketOf(folder, third, COMMIT_QUEUE);
    first.child.stdin.end();
    const outcome = await third.outcome;
    second.child.stdin.end();

    expect(held).toStrictEqual([true, true]);
    expect(ticket?.slots).toStrictEqual([COMMIT_LOCK, COMMIT_LOCK_2]);
    expect(outcome.code).toBe(6);
    expect(outcome.stderr).toMatch(
      /^\[lock\] Waiting for a commit lint slot, held by .+ \(pid \d+\) for \d+s, and by .+ \(pid \d+\) for \d+s; waited \d+s so far\. Commit lints take turns across worktrees on 2 slots of their own, beside the heavy scripts\.\n/u,
    );
  });

  it('runs a commit lint at once while both heavy slots are held', async () => {
    const folder = lockFolder();
    await holdLikeOlderWrapper(folder, LOCK);
    await holdLikeOlderWrapper(folder, LOCK_2);

    const outcome = await withLock([FLAG, ...whole('exit 4')], folder);

    expect(outcome.code).toBe(4);
    expect(outcome.stderr).toBe('');
  });

  it('runs a whole-project and a narrow command at once while a commit lint waits for its slot', async () => {
    const folder = lockFolder();
    const holder = await holdLikeOlderWrapper(folder, COMMIT_LOCK);
    const waiting = start([FLAG, ...whole('exit 0')], folder, ONE_SLOT);
    await untilWaiting(waiting);

    const wholeRun = await withLock(whole('exit 3'), folder);
    const narrowRun = await withLock(narrow('exit 5'), folder);
    holder.stdin.end();

    expect([wholeRun.code, wholeRun.stderr]).toStrictEqual([3, '']);
    expect([narrowRun.code, narrowRun.stderr]).toStrictEqual([5, '']);
    await expect(waiting.outcome).resolves.toMatchObject({ code: 0 });
  });

  it('starts a commit lint under the ceiling of a narrow command, whatever its command', async () => {
    const outcome = await withLock([FLAG, ...whole('exit 0')], lockFolder());

    expect(outcome.code).toBe(0);
    expect(outcome.calls).toStrictEqual([`${scopeFlags} true`, `${scopeFlags} sh -c exit 0 sh`]);
  });

  it('gives up after its wait limit with status 75 and one sentence, runs nothing and leaves the line', async () => {
    const folder = lockFolder();
    const marker = path.join(folder, 'ran');
    const holder = await holdLikeOlderWrapper(folder, COMMIT_LOCK);
    const run = start([FLAG, ...whole('touch "$1"', marker)], folder, {
      ...ONE_SLOT,
      ...SHORT_WAIT,
    });

    await sleep(HOLD_PAST_LIMIT_MS);
    holder.stdin.end();
    const outcome = await run.outcome;

    expect(outcome.code).toBe(75);
    expect(lastLine(outcome.stderr)).toBe(GIVE_UP_AFTER_2S);
    expect(existsSync(marker)).toBe(false);
    expect(queueFiles(folder, COMMIT_QUEUE)).toStrictEqual([]);
  });

  it('keeps a heavy run waiting past the commit lint wait limit', async () => {
    const folder = lockFolder();
    const marker = path.join(folder, 'ran');
    const holder = await holdLikeOlderWrapper(folder, LOCK);
    const run = start(whole('touch "$1"', marker), folder, SHORT_WAIT);

    await sleep(HOLD_PAST_LIMIT_MS);
    holder.stdin.end();
    const outcome = await run.outcome;

    expect(outcome.code).toBe(0);
    expect(existsSync(marker)).toBe(true);
  });

  it('passes --commit-lint after the first word on to the command, which takes heavy slot 1', async () => {
    const folder = lockFolder();
    const started = path.join(folder, 'started');
    const run = start(
      whole('touch "$1"; printf "%s\\n" "$2"; cat > /dev/null', started, FLAG),
      folder,
    );
    await untilStarted(run, started);

    const held = [isLocked(folder, LOCK), existsSync(path.join(folder, `${COMMIT_LOCK}.json`))];
    run.child.stdin.end();
    const outcome = await run.outcome;

    expect(held).toStrictEqual([true, false]);
    expect(outcome.stdout).toBe('--commit-lint\n');
  });

  it('refuses --commit-lint without a command, with status 2 and the usage line', async () => {
    const outcome = await withLock([FLAG], lockFolder());

    expect(outcome.code).toBe(2);
    expect(outcome.stderr).toBe(
      '[lock] Usage: bun scripts/with-lock.ts [--commit-lint] <command> [arguments...]\n',
    );
  });

  it('passes each staged path to the command whole', async () => {
    const paths = ['src/app/(app)/players/[playerId]/page.tsx', 'a b.ts', "it's.ts"];

    const outcome = await withLock([FLAG, ...whole('printf "%s\\n" "$@"', ...paths)], lockFolder());

    expect(outcome.code).toBe(0);
    expect(outcome.stdout).toBe(`${paths.join('\n')}\n`);
  });

  it('takes a commit slot inside a heavy slot, and tells its command that a commit slot is held', async () => {
    const folder = lockFolder();
    const started = path.join(folder, 'started');
    const command = whole('echo "$EGOSCOPE_LOCK_HELD"; touch "$1"; cat > /dev/null', started);
    const run = start([FLAG, ...command], folder, { EGOSCOPE_LOCK_HELD: '1' });
    await untilStarted(run, started);

    const isHeld = isLocked(folder, COMMIT_LOCK);
    run.child.stdin.end();
    const outcome = await run.outcome;

    expect(isHeld).toBe(true);
    expect(outcome).toMatchObject({ code: 0, stdout: 'commit-lint\n' });
  });

  it('takes a commit slot for a commit lint that a heavy command starts', async () => {
    const folder = lockFolder();
    const commitLock = path.join(folder, COMMIT_LOCK);
    // The nested lint finds its commit slot held, by itself, only when it took it.
    const lint = 'flock --nonblock "$1" true || echo held';

    const outcome = await withLock(
      whole('bun "$1" --commit-lint sh -c "$2" sh "$3"', SCRIPT, lint, commitLock),
      folder,
      ONE_SLOT,
    );

    expect(outcome).toMatchObject({ code: 0, stdout: 'held\n' });
  });

  it.each([{ EGOSCOPE_LOCK_HELD: 'commit-lint' }, { CI: 'true' }])(
    'runs a commit lint directly, with no slot and no ceiling, with %o',
    async (env) => {
      const folder = lockFolder();

      const outcome = await withLock([FLAG, ...whole('exit 3')], folder, {
        ...ONE_SLOT,
        ...env,
      });

      expect(outcome).toMatchObject({ code: 3, stderr: '', calls: [] });
      expect(queueFiles(folder, COMMIT_QUEUE)).toStrictEqual([]);
    },
  );

  it('refuses a wrong number of commit slots with status 2, and runs nothing', async () => {
    const folder = lockFolder();
    const marker = path.join(folder, 'ran');

    const outcome = await withLock([FLAG, ...whole('touch "$1"', marker)], folder, {
      [SLOTS_VARIABLE]: '0',
    });

    expect(outcome.code).toBe(2);
    expect(outcome.stderr).toBe(
      '[lock] EGOSCOPE_LOCK_COMMIT_SLOTS must be a positive whole number, not "0".\n',
    );
    expect(existsSync(marker)).toBe(false);
  });

  it('runs the lint without the lock when no commit slot can be locked, and says so', async () => {
    const folder = lockFolder();
    mkdirSync(path.join(folder, COMMIT_LOCK));

    const outcome = await withLock([FLAG, ...whole('exit 7')], folder, ONE_SLOT);

    expect(outcome.code).toBe(7);
    expect(outcome.stderr).toContain(
      `[lock] Cannot lock ${path.join(folder, COMMIT_LOCK)}: running without the shared lock.\n`,
    );
  });
});

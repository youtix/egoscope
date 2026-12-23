import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { totalmem } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

import { describe, expect, it } from 'vitest';

import {
  admissionOf,
  admit,
  describeShortage,
  expectedBytes,
  leftBytes,
  readAvailable,
  readRunning,
  readUsage,
  shortageOf,
  stillToTake,
  systemRoot,
} from './memory-admission';
import { ceilingFor, inGib } from './memory-ceiling';
import {
  COMMIT_LOCK,
  COMMIT_LOCK_2,
  COMMIT_QUEUE,
  isLocked,
  LOCK,
  LOCK_2,
  lockFolder,
  narrowCommands,
  pause,
  queueFiles,
  setAvailable,
  start,
  systemFolder,
  ticketOf,
  until,
  untilHeld,
  untilPolled,
  untilWaiting,
  whole,
  withLock,
} from './with-lock-test-support';

import type { Need, RunningCommand, Shortage } from './memory-admission';
import type { Probe } from './memory-ceiling';

type Run = ReturnType<typeof start>;

// Each wrapper test starts the wrapper, a Bun process, up to four times, and some wait
// through several of its polls, a second apart.
const WRAPPER_TEST_TIMEOUT_MS = 30_000;
// The installed memory of the build machine (`MemTotal` 16,128,380 kB).
const MACHINE = 16_515_461_120;
const WHOLE_EXPECTED = 5_505_153_706;
const NARROW_EXPECTED = 2_752_576_853;
const HEAVY_SLOTS = [LOCK, LOCK_2];
const COMMIT_SLOTS = [COMMIT_LOCK, COMMIT_LOCK_2];
const NARROW_NEED: Need = {
  scope: 'narrow',
  everySlot: HEAVY_SLOTS,
  installedBytes: MACHINE,
};
const WHOLE_NEED: Need = { ...NARROW_NEED, scope: 'whole-project' };
const COMMIT_NEED: Need = { ...NARROW_NEED, everySlot: COMMIT_SLOTS };
const NARROW_RUN: RunningCommand = { slot: LOCK_2, scope: 'narrow', usedBytes: 0 };
const WHOLE_RUN: RunningCommand = { slot: LOCK, scope: 'whole-project', usedBytes: 0 };
const COMMIT_RUN: RunningCommand = { slot: COMMIT_LOCK, scope: 'narrow', usedBytes: 0 };
const SHORTAGE: Shortage = {
  availableBytes: 4_402_341_478,
  reservedBytes: 3_435_973_837,
  runningCount: 2,
  neededBytes: NARROW_EXPECTED,
};

const FLAG = '--commit-lint';
const TWO_SLOTS = { EGOSCOPE_LOCK_COMMIT_SLOTS: '2' };
const FROZEN_60 = { EGOSCOPE_LOCK_FROZEN_SECONDS: '60' };
const WAITING_FOR_MEMORY = '[lock] Waiting for memory: ';
// How long the holder of the give-up test keeps its slot: past the 2-second limit and the
// poll that follows it, so that without the limit the waiter starts, and the test fails.
const HOLD_PAST_LIMIT_MS = 5000;
const SCOPE = '/user.slice/user@1000.service/app.slice/run-p10-i11.scope';

/** What a narrow command is expected to take on the machine that runs the test. */
const narrowExpectedHere = (): number => expectedBytes('narrow', totalmem());

/** The variables of a run that reads the memory of the machine under `root`. */
const memoryAt = (root: string): Readonly<{ EGOSCOPE_LOCK_SYSTEM_ROOT: string }> => ({
  EGOSCOPE_LOCK_SYSTEM_ROOT: root,
});

/** The variables of a run that finds no memory available. */
const noMemory = (): ReturnType<typeof memoryAt> => memoryAt(systemFolder(0));

/** Writes `text` as the file `parts` under `root`. */
function writeUnder(root: string, parts: readonly string[], text: string): void {
  const file = path.join(root, ...parts);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
}

/** Makes `usedBytes` the memory that the scope of process `pid` holds under `root`. */
function setUsage(root: string, pid: number, usedBytes: number): void {
  const stat = `anon_thp 7\nanon ${String(usedBytes)}\nfile 9\n`;
  writeUnder(root, ['sys/fs/cgroup', SCOPE, 'memory.stat'], stat);
  writeUnder(root, ['proc', String(pid), 'cgroup'], `0::${SCOPE}\n`);
}

/** The text of a holder record of this very process, which is alive, unless `pid` says otherwise. */
const recordOf = (command: string, pid = process.pid): string =>
  JSON.stringify({ pid, startedAt: 0, command, cwd: '/work' });

/** Starts a run of the words `args`, with two commit slots, and resolves once it holds `lock`. */
async function hold(folder: string, args: readonly string[], lock: string): Promise<Run> {
  const run = start(args, folder, TWO_SLOTS);
  await untilHeld(folder, lock);
  return run;
}

/** Ends the input of `run`, and so its command, and resolves once it has ended. */
async function finish(run: Run): Promise<void> {
  run.child.stdin.end();
  await run.outcome;
}

describe('the admission by memory', () => {
  it('expects of a command two thirds of its ceiling', () => {
    expect(expectedBytes('whole-project', MACHINE)).toBe(WHOLE_EXPECTED);
    expect(expectedBytes('narrow', MACHINE)).toBe(NARROW_EXPECTED);
  });

  it('starts a narrow command beside a narrow run of unknown usage from the exact room on', () => {
    const running = [NARROW_RUN];

    expect(shortageOf(NARROW_NEED, { availableBytes: 5_505_153_706, running })).toBeUndefined();
    expect(shortageOf(NARROW_NEED, { availableBytes: 5_505_153_705, running })).toStrictEqual({
      availableBytes: 5_505_153_705,
      reservedBytes: NARROW_EXPECTED,
      runningCount: 1,
      neededBytes: NARROW_EXPECTED,
    });
  });

  it.each([
    [WHOLE_RUN, 1_500_000_000, 4_005_153_706],
    [WHOLE_RUN, 0, WHOLE_EXPECTED],
    [NARROW_RUN, NARROW_EXPECTED, 0],
    [NARROW_RUN, 4_000_000_000, 0],
  ])('sets aside for %o that holds %i bytes %i more', (run, usedBytes, bytes) => {
    expect(stillToTake({ ...run, usedBytes }, MACHINE)).toBe(bytes);
  });

  it.each([
    ['a heavy command alone', NARROW_NEED, []],
    ['a heavy command beside a commit lint', WHOLE_NEED, [COMMIT_RUN]],
    ['a commit lint beside both heavy slots', COMMIT_NEED, [WHOLE_RUN, NARROW_RUN]],
  ])('starts %s, the first of its line, with no memory available', (_case, need, running) => {
    expect(shortageOf(need, { availableBytes: 0, running })).toBeUndefined();
  });

  it('sums what the running commands of both lines may still take', () => {
    const running = [
      { ...WHOLE_RUN, usedBytes: 1_500_000_000 },
      COMMIT_RUN,
      { ...COMMIT_RUN, slot: COMMIT_LOCK_2, usedBytes: 4_000_000_000 },
    ];

    expect(shortageOf(NARROW_NEED, { availableBytes: 9_000_000_000, running })).toStrictEqual({
      availableBytes: 9_000_000_000,
      reservedBytes: 6_757_730_559,
      runningCount: 3,
      neededBytes: NARROW_EXPECTED,
    });
  });

  it('starts a run when the available memory cannot be read', () => {
    const view = { availableBytes: undefined, running: [NARROW_RUN] };

    expect(shortageOf(NARROW_NEED, view)).toBeUndefined();
  });

  it('lets a run try the slots of its turn while there is room', () => {
    const view = { availableBytes: 5_505_153_706, running: [NARROW_RUN] };

    expect(admit([LOCK], NARROW_NEED, view)).toStrictEqual({ mayTry: [LOCK], shortage: undefined });
  });

  it.each([
    ['one of them is free', true, [LOCK_2, LOCK]],
    ['each of them has a live holder', false, [LOCK_2]],
    ['its turn gives it none', false, []],
  ])('tries no slot when short, and when %s waits for memory: %s', (_case, waits, mayTry) => {
    const admission = admit(mayTry, NARROW_NEED, { availableBytes: 0, running: [NARROW_RUN] });

    expect(admission.mayTry).toStrictEqual([]);
    expect(admission.shortage !== undefined).toBe(waits);
  });

  it.each<[Probe, readonly string[]]>([
    [{ ok: true }, []],
    [{ ok: false, error: 'no bus', missing: false }, [LOCK]],
  ])('with the probe %o lets a short run try %j', (probe, mayTry) => {
    const folder = lockFolder();
    writeFileSync(path.join(folder, `${LOCK_2}.json`), recordOf('eslint src/a.ts'));
    const limit = { ceiling: ceilingFor('narrow', MACHINE), probe };

    const ask = admissionOf(limit, { ...NARROW_NEED, folder }, noMemory());

    expect(ask([LOCK]).mayTry).toStrictEqual(mayTry);
  });

  it.each([
    [2, '4.10 GiB available, less 3.20 GiB that 2 running commands may still take'],
    [1, '4.10 GiB available, less 3.20 GiB that 1 running command may still take'],
  ])('says what it waits for beside %i running commands', (runningCount, words) => {
    expect(describeShortage({ ...SHORTAGE, runningCount }, 30_000)).toBe(
      `[lock] Waiting for memory: ${words}, and this command needs 2.56 GiB; waited 30s so far. It starts once there is room, or once no other command of its line runs.`,
    );
  });

  it('leaves the available memory less what is set aside, and never less than nothing', () => {
    expect(leftBytes(SHORTAGE)).toBe(966_367_641);
    expect(leftBytes({ ...SHORTAGE, availableBytes: 3_435_973_836 })).toBe(0);
  });
});

describe('the readers of the memory of the machine', () => {
  it.each([
    [{}, '/'],
    [{ EGOSCOPE_LOCK_SYSTEM_ROOT: '' }, '/'],
    [{ EGOSCOPE_LOCK_SYSTEM_ROOT: '/elsewhere' }, '/elsewhere'],
  ])('reads with %o the files under %s', (env, root) => {
    expect(systemRoot(env)).toBe(root);
  });

  it.each([
    ['MemTotal:       16128380 kB\nMemFree:  5 kB\nMemAvailable:    6975208 kB\n', 7_142_612_992],
    ['MemTotal:       16128380 kB\nMemFree:  5 kB\n', undefined],
  ])('reads in %j the available memory %s', (text, bytes) => {
    const root = systemFolder(undefined);
    writeUnder(root, ['proc/meminfo'], text);

    expect(readAvailable(root)).toBe(bytes);
  });

  it('reads no available memory where the file is missing', () => {
    expect(readAvailable(systemFolder(undefined))).toBeUndefined();
  });

  it('reads the memory of the scope of a process, and not its huge pages', () => {
    const root = systemFolder(undefined);
    setUsage(root, 4242, 1_500_000_000);

    expect(readUsage(root, 4242)).toBe(1_500_000_000);
    expect(readUsage(root, 4343)).toBe(0);
  });

  it.each([
    ['a cgroup v1 file', `12:memory:${SCOPE}\n`, SCOPE],
    ['the scope of a session', '0::/user.slice/session-2.scope\n', '/user.slice/session-2.scope'],
    ['a scope without its memory', `0::${SCOPE}\n`, '/elsewhere'],
  ])('counts 0 for %s', (_case, cgroup, scope) => {
    const root = systemFolder(undefined);
    writeUnder(root, ['proc/4242/cgroup'], cgroup);
    writeUnder(root, ['sys/fs/cgroup', scope, 'memory.stat'], 'anon 1500000000\n');

    expect(readUsage(root, 4242)).toBe(0);
  });

  it('finds the live commands of both lines, each with its kind and its memory', () => {
    const [folder, root] = [lockFolder(), systemFolder(undefined)];
    setUsage(root, process.pid, 1000);
    const records: Readonly<Record<string, string>> = {
      [LOCK]: recordOf('vitest run'),
      [LOCK_2]: recordOf('eslint src/a.ts'),
      [COMMIT_LOCK]: recordOf('bun x --no-install eslint src/a.ts'),
      [COMMIT_LOCK_2]: recordOf('eslint src/b.ts', 2 ** 30),
      'egoscope-other.lock': recordOf('vitest run'),
    };
    for (const [slot, record] of Object.entries(records)) {
      writeFileSync(path.join(folder, `${slot}.json`), record);
    }
    // The hold shell's own file, before it renames it over the record.
    writeFileSync(path.join(folder, `${COMMIT_LOCK}.json.4242`), recordOf('eslint src/c.ts'));

    expect(new Set(readRunning(folder, root))).toStrictEqual(
      new Set([
        { slot: COMMIT_LOCK, scope: 'narrow', usedBytes: 1000 },
        { slot: LOCK_2, scope: 'narrow', usedBytes: 1000 },
        { slot: LOCK, scope: 'whole-project', usedBytes: 1000 },
      ]),
    );
  });

  it('finds no command in a lock folder that is missing', () => {
    const missing = path.join(lockFolder(), 'missing');

    expect(readRunning(missing, systemFolder(undefined))).toStrictEqual([]);
  });
});

describe('the wait for memory of the lock wrapper', { timeout: WRAPPER_TEST_TIMEOUT_MS }, () => {
  const narrow = narrowCommands();

  it('starts a commit lint with no memory available while both heavy slots are held', async () => {
    const folder = lockFolder();
    const first = await hold(folder, whole('exec cat'), LOCK);
    const second = await hold(folder, narrow('exec cat'), LOCK_2);

    const outcome = await withLock([FLAG, ...whole('exit 4')], folder, noMemory());
    await Promise.all([finish(first), finish(second)]);

    expect(outcome).toMatchObject({ code: 4, stderr: '' });
  });

  it('starts a whole-project command with no memory available while a commit lint runs', async () => {
    const folder = lockFolder();
    const lint = await hold(folder, [FLAG, ...whole('exec cat')], COMMIT_LOCK);

    const outcome = await withLock(whole('exit 3'), folder, noMemory());
    await finish(lint);

    expect(outcome).toMatchObject({ code: 3, stderr: '' });
  });

  it('makes a second commit lint wait for memory, says so, and starts it beside the first once there is room', async () => {
    const [folder, root] = [lockFolder(), systemFolder(0)];
    const first = await hold(folder, [FLAG, ...whole('exec cat')], COMMIT_LOCK);
    const second = start([FLAG, ...whole('exit 6')], folder, { ...TWO_SLOTS, ...memoryAt(root) });
    await untilWaiting(second);

    const isSlotFree = !isLocked(folder, COMMIT_LOCK_2);
    setAvailable(root, 4 * totalmem());
    const outcome = await second.outcome;
    const isFirstRunning = first.child.exitCode === null;
    await finish(first);

    expect(isSlotFree).toBe(true);
    expect(outcome.code).toBe(6);
    const needed = inGib(narrowExpectedHere());
    expect(outcome.stderr).toMatch(/; waited \d+s so far\. It starts once there is room, /u);
    expect(outcome.stderr).toContain(
      `${WAITING_FOR_MEMORY}0.00 GiB available, less ${needed} that 1 running command may still take, and this command needs ${needed}; `,
    );
    expect(isFirstRunning).toBe(true);
  });

  it('starts a narrow command with no memory available once the whole-project one beside it ends', async () => {
    const folder = lockFolder();
    const ran = path.join(folder, 'ran');
    const holder = await hold(folder, whole('exec cat'), LOCK);
    const waiter = start(narrow('touch "$1"', ran), folder, noMemory());
    await untilWaiting(waiter);
    await untilPolled(folder, waiter, 2);

    const hasRunBeside = existsSync(ran);
    await finish(holder);
    const outcome = await waiter.outcome;

    expect(hasRunBeside).toBe(false);
    expect(outcome.code).toBe(0);
    expect(outcome.stderr).toContain(WAITING_FOR_MEMORY);
    expect(existsSync(ran)).toBe(true);
  });

  it('counts the memory that the running command already holds as taken', async () => {
    const [folder, needed] = [lockFolder(), narrowExpectedHere()];
    // Room for the waiter and for half of what the holder may still take.
    const root = systemFolder(needed * 1.5);
    const holder = await hold(folder, narrow('exec cat'), LOCK_2);
    const waiter = start(narrow('exit 5'), folder, memoryAt(root));
    await untilWaiting(waiter);
    await untilPolled(folder, waiter, 2);
    const isWaiting = waiter.child.exitCode === null;

    const record = readFileSync(path.join(folder, `${LOCK_2}.json`), 'utf8');
    const pid = Number(/"pid":(?<pid>\d+)/u.exec(record)?.groups?.['pid']);
    setUsage(root, pid, Math.ceil(needed * 0.6));
    const outcome = await waiter.outcome;
    const isHolderRunning = holder.child.exitCode === null;
    await finish(holder);

    expect(isWaiting).toBe(true);
    expect(outcome.code).toBe(5);
    expect(outcome.stderr).toContain(WAITING_FOR_MEMORY);
    expect(isHolderRunning).toBe(true);
  });

  it('keeps a younger narrow command behind a whole-project one that waits for memory', async () => {
    const folder = lockFolder();
    const order = path.join(folder, 'order');
    const holder = await hold(folder, narrow('exec cat'), LOCK_2);
    const older = start(whole('echo whole >> "$1"', order), folder, noMemory());
    await until(() => ticketOf(folder, older)?.slots.length === 2);
    const claimed = ticketOf(folder, older)?.slots;
    const resume = await pause(older);
    // Without memory of its own, it starts only as the first of its line: once slot 2
    // frees if the ticket did not hold it back, and else once the older run has ended.
    const younger = start(narrow('echo narrow >> "$1"', order), folder, {
      ...FROZEN_60,
      ...noMemory(),
    });
    await untilWaiting(younger);

    await finish(holder);
    await untilPolled(folder, younger, 2);
    const hasPassed = existsSync(order);
    resume();
    const outcomes = await Promise.all([older.outcome, younger.outcome]);

    expect(claimed).toStrictEqual([LOCK, LOCK_2]);
    expect(hasPassed).toBe(false);
    expect(outcomes.map(({ code }) => code)).toStrictEqual([0, 0]);
    expect(readFileSync(order, 'utf8')).toBe('whole\nnarrow\n');
  });

  it('leaves slot 2 to a younger narrow command while a whole-project one waits for slot 1, short of memory or not', async () => {
    const folder = lockFolder();
    const holder = await hold(folder, whole('exec cat'), LOCK);
    const older = start(whole('exit 3'), folder, noMemory());
    await untilWaiting(older);
    await untilPolled(folder, older, 2);

    const claimed = ticketOf(folder, older)?.slots;
    const younger = await withLock(narrow('exit 5'), folder);
    await finish(holder);
    const outcome = await older.outcome;

    expect(claimed).toStrictEqual([LOCK]);
    expect(younger).toMatchObject({ code: 5, stderr: '' });
    expect(outcome.code).toBe(3);
    expect(outcome.stderr).toContain('[lock] Waiting for "sh -c exec cat sh" in ');
    expect(outcome.stderr).not.toContain(WAITING_FOR_MEMORY);
  });

  it('gives up on a commit lint short of memory past its wait limit, with status 75 and a sentence that says so', async () => {
    const folder = lockFolder();
    const ran = path.join(folder, 'ran');
    const holder = await hold(folder, [FLAG, ...whole('exec cat')], COMMIT_LOCK);
    const run = start([FLAG, ...whole('touch "$1"', ran)], folder, {
      ...TWO_SLOTS,
      ...noMemory(),
      EGOSCOPE_LOCK_COMMIT_WAIT_SECONDS: '2',
    });

    await sleep(HOLD_PAST_LIMIT_MS);
    const isHolderRunning = holder.child.exitCode === null;
    await finish(holder);
    const outcome = await run.outcome;

    expect(isHolderRunning).toBe(true);
    expect(outcome.code).toBe(75);
    expect(outcome.stderr.trimEnd().split('\n').at(-1)).toBe(
      `[lock] The machine is short of memory: this commit's lint waited more than 2s and needs ${inGib(narrowExpectedHere())}, with 0.00 GiB left, so nothing was committed; commit again in a few minutes.`,
    );
    expect(existsSync(ran)).toBe(false);
    expect(queueFiles(folder, COMMIT_QUEUE)).toStrictEqual([]);
  });

  it('gives up on a whole-project command short of memory when the holder of slot 2 passes the limit', async () => {
    const folder = lockFolder();
    const command = narrow('sleep 4');
    const holder = await hold(folder, command, LOCK_2);

    const outcome = await withLock(whole('exit 0'), folder, {
      ...noMemory(),
      EGOSCOPE_LOCK_LIMIT_SECONDS: '1',
    });
    await holder.outcome;

    expect(outcome.code).toBe(1);
    expect(outcome.stderr).toMatch(/\[lock\] Gave up after waiting \d+s: "/u);
    expect(outcome.stderr).toContain(`: "${command.join(' ')}" in `);
    expect(outcome.stderr).toContain(`more than the 1s limit (${path.join(folder, LOCK_2)})`);
  });

  it('ends the wait for memory on SIGTERM with status 143, and never runs the command', async () => {
    const folder = lockFolder();
    const ran = path.join(folder, 'ran');
    const holder = await hold(folder, narrow('exec cat'), LOCK_2);
    const waiter = start(narrow('touch "$1"', ran), folder, noMemory());
    await untilWaiting(waiter);

    waiter.child.kill('SIGTERM');
    const outcome = await waiter.outcome;
    const isHolderRunning = holder.child.exitCode === null;
    await finish(holder);

    expect(isHolderRunning).toBe(true);
    expect(outcome.code).toBe(143);
    expect(outcome.stderr).toContain(WAITING_FOR_MEMORY);
    expect(existsSync(ran)).toBe(false);
    expect(queueFiles(folder)).toStrictEqual([]);
  });

  it.each([
    ['the system grants no ceiling', () => ({ ...noMemory(), EGOSCOPE_TEST_SCOPE: 'refused' })],
    ['the memory cannot be read', () => memoryAt(systemFolder(undefined))],
  ])('starts a second run at once where %s', async (_case, variables) => {
    const folder = lockFolder();
    const holder = await hold(folder, narrow('exec cat'), LOCK_2);

    const outcome = await withLock(narrow('exit 5'), folder, variables());
    await finish(holder);

    expect(outcome.code).toBe(5);
    expect(outcome.stderr).not.toContain('Waiting for');
  });
});

import { chmodSync, existsSync, linkSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  checkWait,
  describeHolder,
  formatDuration,
  isAlive,
  isOverLimit,
  parseTicket,
  readDelays,
  takeTurn,
  unknownSince,
} from './lock-queue';
import {
  holdLikeOlderWrapper,
  isLocked,
  kill,
  LOCK,
  LOCK_2,
  lockFolder,
  narrowCommands,
  pause,
  QUEUE,
  queueFiles,
  start,
  stateOf,
  ticketOf,
  until,
  untilHeld,
  untilPolled,
  untilWaiting,
  whole,
  withLock,
} from './with-lock-test-support';

import type { FoundTicket, Sighting, Ticket } from './lock-queue';

type Run = ReturnType<typeof start>;

const ORDER = 'order';
const NOW = 5_000_000;
const DELAYS = { frozenMs: 20_000, limitMs: 1_800_000 };
const FROZEN_60 = { EGOSCOPE_LOCK_FROZEN_SECONDS: '60' };
const READ_ONLY = 0o555;
const WRITABLE = 0o755;
const HOLDER = { pid: 4242, startedAt: 1_000_000, command: 'vitest run', cwd: '/work/tree' };
const SLOT_RULE =
  'Heavy scripts take turns across worktrees on two slots: a whole-project one takes the first alone, a narrow one either.';

/** A ticket of the line, whole-project unless `slots` says otherwise. */
const ticket = (pid: number, arrivedAt: number, slots: readonly string[] = [LOCK]): Ticket => ({
  pid,
  arrivedAt,
  polls: 0,
  polledAt: NOW,
  slots,
  command: `run ${String(pid)}`,
  cwd: '/work',
});

const nameOf = ({ pid, arrivedAt }: Ticket): string => `${String(pid)}-${String(arrivedAt)}.json`;

const live = (...tickets: Ticket[]): FoundTicket[] =>
  tickets.map((found) => ({ name: nameOf(found), ticket: found, alive: true }));

/** Takes the turn of `own` among the tickets `found`, at `now`, with what it has `seen`. */
function turnOf(
  own: Ticket,
  found: readonly FoundTicket[],
  { now = NOW, seen = new Map<string, Sighting>() } = {},
): ReturnType<typeof takeTurn> {
  return takeTurn({ found, own, sightings: seen, now }, DELAYS);
}

/** Every order of `items`. */
function permutations<T>(items: readonly T[]): T[][] {
  if (items.length <= 1) {
    return [[...items]];
  }
  return items.flatMap((item, index) => {
    const others = items.filter((_other, at) => at !== index);
    return permutations(others).map((rest) => [item, ...rest]);
  });
}

/** A whole-project command that appends `number` to the file `order` of `folder`. */
const appendTo = (folder: string, number: number): string[] =>
  whole('echo "$1" >> "$2"', String(number), path.join(folder, ORDER));

/** Starts a waiter that appends `number` to `order`, and resolves once it is in line. */
async function lineUp(folder: string, number: number): Promise<Run> {
  const run = start(appendTo(folder, number), folder, FROZEN_60);
  await until(() => ticketOf(folder, run) !== undefined);
  return run;
}

describe('lock-queue', { timeout: 30_000 }, () => {
  const narrow = narrowCommands();

  it('counts a process of another user as alive, and a pid that no process has as gone', () => {
    // Pid 1 belongs to root: another user is refused the signal (EPERM), root may send it.
    // No process has a pid above Linux's highest `pid_max`, 2 ** 22.
    expect([isAlive(1), isAlive(2 ** 22 + 1)]).toStrictEqual([true, false]);
  });

  it('reads a complete ticket', () => {
    const complete = ticket(42, 7, [LOCK_2, LOCK]);

    expect(parseTicket(JSON.stringify(complete))).toStrictEqual(complete);
  });

  it.each<[string, Readonly<Record<string, unknown>>]>([
    ...Object.keys(ticket(1, 1)).map((field): [string, Record<string, unknown>] => [
      `without ${field}`,
      { [field]: undefined },
    ]),
    ['with a pid that is not a number', { pid: '42' }],
    ['with slots that are not a list', { slots: LOCK }],
    ['with a slot that is not a name', { slots: [LOCK, 1] }],
  ])('rejects a ticket %s', (_case, change) => {
    const text = JSON.stringify({ ...ticket(42, 7), ...change });

    expect(parseTicket(text)).toBeUndefined();
  });

  it.each(['null', '{"pid":', '', '42'])('rejects %j, which is no ticket', (text) => {
    expect(parseTicket(text)).toBeUndefined();
  });

  it('reads the delays, 30 minutes and 20 seconds unless the variables say otherwise', () => {
    expect(readDelays({})).toStrictEqual({ ok: true, delays: DELAYS });
    expect(
      readDelays({ EGOSCOPE_LOCK_LIMIT_SECONDS: '1.5', EGOSCOPE_LOCK_FROZEN_SECONDS: '60' }),
    ).toStrictEqual({ ok: true, delays: { limitMs: 1500, frozenMs: 60_000 } });
    expect(
      readDelays({ EGOSCOPE_LOCK_LIMIT_SECONDS: 'x', EGOSCOPE_LOCK_FROZEN_SECONDS: 'y' }),
    ).toStrictEqual({
      ok: false,
      error: '[lock] EGOSCOPE_LOCK_LIMIT_SECONDS must be a positive number of seconds, not "x".',
    });
  });

  const arrivals = [ticket(30, 1), ticket(20, 2), ticket(10, 3)];

  it.each(
    permutations(arrivals).map((order): [string, Ticket[]] => [
      order.map(({ pid }) => pid).join(', '),
      order,
    ]),
  )(
    'lets only the first arrival try slot 1, and lists the others ahead oldest first, with the tickets read in the order of pids %s',
    (_order, order) => {
      const turns = arrivals.map((own) => turnOf(own, live(...order)));

      expect(turns.map(({ mayTry }) => mayTry)).toStrictEqual([[LOCK], [], []]);
      expect(turns.map(({ ahead }) => ahead.map(({ pid }) => pid))).toStrictEqual([
        [],
        [30],
        [30, 20],
      ]);
    },
  );

  it('lets a narrow ticket newer than a whole-project one try slot 2, and not slot 1', () => {
    const [older, own] = [ticket(1, 1), ticket(2, 2, [LOCK_2, LOCK])];

    expect(turnOf(own, live(older, own))).toMatchObject({ mayTry: [LOCK_2], ahead: [older] });
  });

  it('does not count an older ticket that names none of its slots', () => {
    const [older, own] = [ticket(1, 1, [LOCK_2]), ticket(2, 2)];

    expect(turnOf(own, live(older, own))).toMatchObject({ mayTry: [LOCK], ahead: [] });
  });

  it('orders tickets that arrived together by the smaller pid', () => {
    const [low, high] = [ticket(5, 2), ticket(6, 2)];

    expect(turnOf(high, live(low, high))).toMatchObject({ mayTry: [], ahead: [low] });
    expect(turnOf(low, live(low, high))).toMatchObject({ mayTry: [LOCK], ahead: [] });
  });

  it('passes over a ticket whose process is gone, and marks it to be deleted', () => {
    const [dead, own] = [ticket(1, 1), ticket(2, 2)];
    const turn = turnOf(own, [{ name: nameOf(dead), ticket: dead, alive: false }, ...live(own)]);

    expect(turn).toMatchObject({ mayTry: [LOCK], ahead: [], stale: [nameOf(dead)] });
    expect(turn.sightings).toStrictEqual(new Map([[nameOf(own), { polls: 0, changedAt: NOW }]]));
  });

  it('deletes a ticket that has not polled within the limit, and keeps one that polled at the limit', () => {
    const own = ticket(3, 3);
    const late = { ...ticket(1, 1), polledAt: NOW - DELAYS.limitMs - 1 };
    const onTime = { ...ticket(2, 2), polledAt: NOW - DELAYS.limitMs };

    expect(turnOf(own, live(late, onTime, own))).toMatchObject({
      mayTry: [],
      ahead: [onTime],
      stale: [nameOf(late)],
    });
  });

  it('passes over a ticket whose polls it has seen unchanged for more than 20 seconds, and no sooner', () => {
    const [older, own] = [ticket(1, 1), ticket(2, 2)];
    const seen = new Map([[nameOf(older), { polls: older.polls, changedAt: NOW }]]);

    expect(turnOf(own, live(older, own), { seen, now: NOW + 20_000 }).mayTry).toStrictEqual([]);
    expect(turnOf(own, live(older, own), { seen, now: NOW + 20_001 }).mayTry).toStrictEqual([LOCK]);
  });

  it('counts a ticket as changing when it first sees it and when its polls change, and keeps the time otherwise', () => {
    const [older, own] = [ticket(1, 1), ticket(2, 2)];
    const raised = { ...older, polls: 4 };
    const seen = new Map([[nameOf(older), { polls: 0, changedAt: NOW }]]);
    const later = NOW + 30_000;

    expect(turnOf(own, live(older), { now: later }).sightings.get(nameOf(older))).toStrictEqual({
      polls: 0,
      changedAt: later,
    });
    expect(turnOf(own, live(raised), { seen, now: later })).toMatchObject({ ahead: [raised] });
    expect(turnOf(own, live(raised), { seen, now: later }).sightings).toStrictEqual(
      new Map([[nameOf(older), { polls: 4, changedAt: later }]]),
    );
    expect(turnOf(own, live(older), { seen, now: later }).sightings).toStrictEqual(seen);
  });

  it.each([
    [0, '0s'],
    [45_000, '45s'],
    [125_000, '2m 05s'],
    [1_800_000, '30m 00s'],
    [-5000, '0s'],
  ])('formats %i ms as %s', (milliseconds, expected) => {
    expect(formatDuration(milliseconds)).toBe(expected);
  });

  it.each([
    [60_000, true],
    [61_000, false],
    [62_000, false],
  ])(
    'judges a holder that has held its slot for 61 s, waited for 11 s, against a limit of %i ms: over it is %s',
    (limitMs, expected) => {
      const timing = { now: HOLDER.startedAt + 61_000, waitStart: HOLDER.startedAt + 50_000 };

      expect(isOverLimit({ holder: HOLDER, unknownSince: undefined }, { ...timing, limitMs })).toBe(
        expected,
      );
    },
  );

  it.each([
    [2_395_000, false],
    [2_390_000, false],
    [2_389_999, true],
    [undefined, false],
  ])(
    'judges a slot found busy with no live record since %s, at 2,400,000 after a wait from 0, against a limit of 10 s: over it is %s',
    (since, expected) => {
      const longWait = { now: 2_400_000, waitStart: 0, limitMs: 10_000 };

      expect(isOverLimit({ holder: undefined, unknownSince: since }, longWait)).toBe(expected);
    },
  );

  type UnknownCase = Readonly<{
    name: string;
    holder?: typeof HOLDER;
    busy?: boolean;
    previous?: number;
    expected?: number;
  }>;

  it.each([
    { name: 'a live record starts the count again', holder: HOLDER, busy: true, previous: 5000 },
    { name: 'a first attempt that finds the slot busy starts it', busy: true, expected: 9000 },
    { name: 'a later one keeps it', busy: true, previous: 5000, expected: 5000 },
    { name: 'a poll that does not try the slot keeps it', previous: 5000, expected: 5000 },
    { name: 'and does not start it' },
  ])(
    'counts an unknown holder from the first attempt in a row that found its slot busy: $name',
    ({ holder, busy = false, previous, expected }: UnknownCase) => {
      expect(unknownSince(previous, { holder, busy, now: 9000 })).toBe(expected);
    },
  );

  it('names the holder, where it runs and for how long', () => {
    expect(describeHolder(HOLDER, HOLDER.startedAt + 90_000, '/git/egoscope-heavy.lock')).toBe(
      '"vitest run" in /work/tree (pid 4242), which has held the lock for 1m 30s',
    );
  });

  it('says that a process left in the background holds the lock when no run is recorded', () => {
    expect(describeHolder(undefined, 0, '/git/egoscope-heavy.lock')).toBe(
      'a process that an earlier command left running in the background, which still holds the lock (find it with `fuser -v /git/egoscope-heavy.lock`)',
    );
  });

  describe('tells a waiter', () => {
    const now = HOLDER.startedAt + 90_000;
    const timing = { now, waitStart: now - 45_000, limitMs: DELAYS.limitMs };
    const held = { lockPath: '/git/egoscope-heavy.lock', holder: HOLDER, unknownSince: undefined };
    const left = { lockPath: '/git/egoscope-heavy-2.lock', holder: undefined, unknownSince: now };
    const untried = { ...left, unknownSince: undefined };
    const ahead = [{ ...ticket(30, now - 60_000), command: 'eslint src', cwd: '/other/tree' }];
    const heldText = '"vitest run" in /work/tree (pid 4242), which has held the lock for 1m 30s';
    const firstAhead = '"eslint src" in /other/tree (pid 30), which has waited 1m 00s';

    it('first in line, whom it waits for, as before the line', () => {
      expect(checkWait([held], [], timing)).toStrictEqual({
        giveUp: false,
        message: `[lock] Waiting for ${heldText}; waited 45s so far. ${SLOT_RULE}`,
      });
    });

    it('with one run ahead, its place in line and that run', () => {
      expect(checkWait([left, held], ahead, timing).message).toBe(
        `[lock] Waiting for ${describeHolder(undefined, now, left.lockPath)}, and for ${heldText}, and for the run ahead in line, ${firstAhead}; number 2 in line, waited 45s so far. ${SLOT_RULE}`,
      );
    });

    it('with several runs ahead, the first of them, and not a slot it has not found busy', () => {
      expect(checkWait([untried], [...ahead, ticket(20, now)], timing).message).toBe(
        `[lock] Waiting for the 2 runs ahead in line, the first ${firstAhead}; number 3 in line, waited 45s so far. ${SLOT_RULE}`,
      );
    });

    it('to give up on a holder past the limit, whether or not its turn has come', () => {
      expect(checkWait([untried, held], ahead, { ...timing, limitMs: 60_000 })).toStrictEqual({
        giveUp: true,
        message: `[lock] Gave up after waiting 45s: ${heldText}, more than the 1m 00s limit (/git/egoscope-heavy.lock). If that run is stuck, stop it, then run this command again.`,
      });
    });
  });

  it('serves three waiters in arrival order, whatever the order of their polls', async () => {
    const folder = lockFolder();
    const holder = start(whole('exec cat'), folder);
    await untilHeld(folder);
    const first = await lineUp(folder, 1);
    const second = await lineUp(folder, 2);
    const third = await lineUp(folder, 3);
    const resumeFirst = await pause(first);
    const resumeSecond = await pause(second);

    holder.child.stdin.end();
    await holder.outcome;
    await untilPolled(folder, third, 2);
    expect(existsSync(path.join(folder, ORDER))).toBe(false);
    resumeSecond();
    await untilPolled(folder, second, 2);
    expect(existsSync(path.join(folder, ORDER))).toBe(false);
    resumeFirst();
    const outcomes = await Promise.all([first.outcome, second.outcome, third.outcome]);
    const order = readFileSync(path.join(folder, ORDER), 'utf8');

    expect({ codes: outcomes.map(({ code }) => code), order }).toStrictEqual({
      codes: [0, 0, 0],
      order: '1\n2\n3\n',
    });
    expect(third.stderr()).toContain(
      `, and for the 2 runs ahead in line, the first "${appendTo(folder, 1).join(' ')}" in ${process.cwd()} (pid ${String(first.child.pid)}), which has waited `,
    );
    expect(third.stderr()).toMatch(/; number 3 in line, waited \d+s so far\. /u);
  });

  it('keeps a late arrival behind an earlier waiter, and says its place in line', async () => {
    const folder = lockFolder();
    const holder = start(whole('exec cat'), folder);
    await untilHeld(folder);
    const first = start(appendTo(folder, 1), folder);
    await untilWaiting(first);
    const resume = await pause(first);
    holder.child.stdin.end();
    await holder.outcome;

    const second = start(appendTo(folder, 2), folder, FROZEN_60);
    await Promise.race([untilWaiting(second), second.exited]);
    resume();
    const outcomes = await Promise.all([first.outcome, second.outcome]);

    // No holder is named: slot 1 is free, and the waiter has not tried it.
    expect(second.stderr()).toMatch(
      /^\[lock\] Waiting for the run ahead in line, .*, which has waited \d+s; number 2 in line, waited \d+s so far\. /u,
    );
    expect(second.stderr()).toContain(
      `the run ahead in line, "${appendTo(folder, 1).join(' ')}" in ${process.cwd()} (pid ${String(first.child.pid)}), `,
    );
    expect(outcomes.map(({ code }) => code)).toStrictEqual([0, 0]);
    expect(readFileSync(path.join(folder, ORDER), 'utf8')).toBe('1\n2\n');
  });

  it('passes over and deletes the ticket of a waiter that was killed, and its temporary file', async () => {
    const folder = lockFolder();
    const holder = start(whole('exec cat'), folder);
    await untilHeld(folder);
    const first = start(appendTo(folder, 1), folder);
    await untilWaiting(first);
    await kill(first);
    expect(ticketOf(folder, first)).toBeDefined();
    writeFileSync(path.join(folder, QUEUE, `${String(first.child.pid)}-0.json.tmp`), '{"pid":');
    holder.child.stdin.end();
    await holder.outcome;

    const second = await withLock(appendTo(folder, 2), folder, FROZEN_60);

    expect(second).toMatchObject({ code: 0, stderr: '' });
    expect(queueFiles(folder)).toStrictEqual([]);
  });

  it('rewrites its ticket whole at every poll, by a rename over the ticket', async () => {
    const folder = lockFolder();
    const holder = start(whole('exec cat'), folder);
    await untilHeld(folder);
    const first = await lineUp(folder, 1);
    const own = `${String(first.child.pid)}-`;
    const name = queueFiles(folder).find((file) => file.startsWith(own) && file.endsWith('.json'));
    const other = path.join(folder, 'other');
    // A write through the ticket's path would change `other` as well.
    linkSync(path.join(folder, QUEUE, name ?? ''), other);
    const before = readFileSync(other, 'utf8');
    await untilPolled(folder, first, 2);
    holder.child.stdin.end();
    await Promise.all([holder.outcome, first.outcome]);

    expect(readFileSync(other, 'utf8')).toBe(before);
  });

  it('passes over a stopped oldest waiter once the frozen delay has passed, and no sooner', async () => {
    const folder = lockFolder();
    const holder = start(whole('exec cat'), folder);
    await untilHeld(folder);
    const first = start(appendTo(folder, 1), folder);
    await untilWaiting(first);
    const resume = await pause(first);
    holder.child.stdin.end();
    await holder.outcome;

    const startedAt = performance.now();
    const second = await withLock(appendTo(folder, 2), folder, {
      EGOSCOPE_LOCK_FROZEN_SECONDS: '2',
    });
    expect(stateOf(first.child.pid ?? 0)).toBe('T');
    resume();
    const firstOutcome = await first.outcome;

    expect(second.code).toBe(0);
    expect(second.endedAt - startedAt).toBeGreaterThanOrEqual(2000);
    expect(firstOutcome.code).toBe(0);
    expect(readFileSync(path.join(folder, ORDER), 'utf8')).toBe('2\n1\n');
  });

  it('lets a file that is no ticket block nobody, and keeps it while its pid lives', async () => {
    const folder = lockFolder();
    mkdirSync(path.join(folder, QUEUE));
    const pid = String(process.pid);
    // A garbled ticket, a complete older ticket not yet renamed into place, and a stray note.
    const files = {
      [`${pid}-0.json`]: '{"pid":',
      [`${pid}-1.json.tmp`]: JSON.stringify(ticket(process.pid, 1)),
      notes: 'no ticket',
    };
    for (const [name, text] of Object.entries(files)) {
      writeFileSync(path.join(folder, QUEUE, name), text);
    }

    const outcome = await withLock(whole('true'), folder);

    expect(outcome).toMatchObject({ code: 0, stderr: '' });
    expect(new Set(queueFiles(folder))).toStrictEqual(new Set(Object.keys(files)));
  });

  it('leaves the line once it holds its slot, so that its run keeps nobody waiting', async () => {
    const folder = lockFolder();
    const narrowRun = start(narrow('exec cat'), folder);
    await untilHeld(folder, LOCK_2);
    await until(() => queueFiles(folder).length === 0);

    // A newer whole-project run would wait for the narrow one if it were still in line.
    const wholeRun = await withLock(whole('true'), folder);
    const isStillHeld = isLocked(folder, LOCK_2);
    narrowRun.child.stdin.end();
    await narrowRun.outcome;

    expect(wholeRun).toMatchObject({ code: 0, stderr: '' });
    expect(isStillHeld).toBe(true);
  });

  it('serves the waiters behind a holder of the older wrapper in arrival order', async () => {
    const folder = lockFolder();
    const older = await holdLikeOlderWrapper(folder);
    const first = start(appendTo(folder, 1), folder);
    await untilWaiting(first);
    const second = start(appendTo(folder, 2), folder);
    await untilWaiting(second);

    older.stdin.end();
    const outcomes = await Promise.all([first.outcome, second.outcome]);

    expect(outcomes.map(({ code }) => code)).toStrictEqual([0, 0]);
    expect(readFileSync(path.join(folder, ORDER), 'utf8')).toBe('1\n2\n');
    expect(first.stderr()).toContain(
      '[lock] Waiting for a process that an earlier command left running in the background',
    );
    expect(second.stderr()).toMatch(/^\[lock\] Waiting for the run ahead in line, /u);
  });

  it('lets a narrow waiter take slot 2 while an older whole-project waiter waits for slot 1', async () => {
    const folder = lockFolder();
    const wholeHolder = start(whole('exec cat'), folder);
    await untilHeld(folder, LOCK);
    const narrowHolder = start(narrow('exec cat'), folder);
    await untilHeld(folder, LOCK_2);
    const first = start(appendTo(folder, 1), folder);
    await untilWaiting(first);
    const narrowWaiter = start(narrow('echo n >> "$1"', path.join(folder, ORDER)), folder);
    await untilWaiting(narrowWaiter);

    narrowHolder.child.stdin.end();
    const narrowOutcome = await narrowWaiter.outcome;
    const isFirstWaiting = first.child.exitCode === null;
    wholeHolder.child.stdin.end();
    const firstOutcome = await first.outcome;

    expect(narrowOutcome.code).toBe(0);
    expect(narrowWaiter.stderr()).toContain('the run ahead in line, ');
    expect(isFirstWaiting).toBe(true);
    expect(firstOutcome.code).toBe(0);
    expect(readFileSync(path.join(folder, ORDER), 'utf8')).toBe('n\n1\n');
  });

  it('runs without a place in line when the line cannot be used, and says so', async () => {
    const folder = lockFolder();
    writeFileSync(path.join(folder, QUEUE), '');

    const outcome = await withLock(whole('true'), folder);

    expect(outcome.code).toBe(0);
    expect(outcome.stderr).toBe(
      `[lock] Cannot join the queue in ${path.join(folder, QUEUE)}: waiting without a place in it.\n`,
    );
  });

  it('says once that it cannot join a line it can only read, and still waits behind the older tickets', async () => {
    const folder = lockFolder();
    const queue = path.join(folder, QUEUE);
    const holder = start(whole('exec cat'), folder);
    await untilHeld(folder);
    const first = start(appendTo(folder, 1), folder);
    await untilWaiting(first);
    chmodSync(queue, READ_ONLY);
    const second = start(appendTo(folder, 2), folder);
    // The lock folder is removed once the test ends, which a read-only line would prevent.
    const outcomes = await (async () => {
      try {
        await untilWaiting(second);
        holder.child.stdin.end();
        return await Promise.all([first.outcome, second.outcome, holder.outcome]);
      } finally {
        chmodSync(queue, WRITABLE);
      }
    })();

    const unplaced = `[lock] Cannot join the queue in ${queue}: waiting without a place in it.\n`;
    expect(second.stderr().split(unplaced)).toHaveLength(2);
    expect(second.stderr()).toContain('the run ahead in line, ');
    expect(outcomes.map(({ code }) => code)).toStrictEqual([0, 0, 0]);
    expect(readFileSync(path.join(folder, ORDER), 'utf8')).toBe('1\n2\n');
  });

  it('makes every waiter give up on a holder past the limit, and leaves no ticket behind', async () => {
    const folder = lockFolder();
    const limit = { EGOSCOPE_LOCK_LIMIT_SECONDS: '2' };
    const holder = start(whole('exec cat'), folder);
    await untilHeld(folder);
    const first = start(appendTo(folder, 1), folder, limit);
    await untilWaiting(first);
    const second = start(appendTo(folder, 2), folder, limit);

    const outcomes = await Promise.all([first.outcome, second.outcome]);
    holder.child.stdin.end();
    await holder.outcome;

    for (const { code, stderr } of outcomes) {
      expect(code).toBe(1);
      expect(stderr).toMatch(
        /\[lock\] Gave up after waiting \d+s: "sh -c exec cat sh" in .+ \(pid \d+\), which has held the lock for \d+s, more than the 2s limit/u,
      );
    }
    expect(queueFiles(folder)).toStrictEqual([]);
    expect(existsSync(path.join(folder, ORDER))).toBe(false);
  });
});

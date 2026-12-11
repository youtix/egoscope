import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { totalmem } from 'node:os';
import path from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import {
  ceilingFor,
  commandLine,
  heapFor,
  killNotice,
  noticeFor,
  readProbe,
} from './memory-ceiling';
import {
  holdLikeOlderWrapper,
  LOCK,
  LOCK_2,
  lockFolder,
  narrowCommands,
  start,
  until,
  untilHeld,
  untilWaiting,
  whole,
  withLock,
} from './with-lock-test-support';

import type { Ceiling, Limit, Probe, ProbeRun } from './memory-ceiling';

// The installed memory of the build machine (`MemTotal` 16,128,380 kB), and one whose
// halves and quarters do not divide evenly.
const MACHINE = 16_515_461_120;
const ODD = 16_000_000_002;
// A machine of 8 GiB, whose half is exactly the largest heap that Node gives by itself.
const SMALL = 8_589_934_592;
const LARGEST_NODE_HEAP_MIB = 4096;
// The mode of a stand-in program: executable.
const EXECUTABLE = 0o755;
const GRANTED: Probe = { ok: true };
const BUS = 'Failed to connect to bus: No medium found';
const FAILED: Probe = {
  ok: false,
  error: `systemd-run ended with status 1: ${BUS}`,
  missing: false,
};
const MISSING: Probe = { ok: false, error: 'systemd-run is missing', missing: true };
const MISSING_PROGRAM = 'egoscope-missing-program';
// Each test starts the wrapper, a Bun process, once or twice, and some wait for a slot.
const WRAPPER_TEST_TIMEOUT_MS = 30_000;

/** A `spawnSync` result of the probe: an exit with status 0 unless `run` says otherwise. */
const probeRun = (run: Partial<ProbeRun>): ProbeRun => ({
  status: 0,
  signal: null,
  stderr: '',
  ...run,
});

/** An error of `spawnSync` with its code, as Bun gives it. */
const spawnError = (code: string, message: string): Error =>
  Object.assign(new Error(message), { code });

const limitOf = (ceiling: Ceiling, probe: Probe): Limit => ({ ceiling, probe });

/** The properties of the scope under `bytes`, as the fake `systemd-run` records them. */
const scopeProperties = (bytes: number): string =>
  `--user --scope -q -p MemoryMax=${String(bytes)} -p MemorySwapMax=0 -p OOMPolicy=kill`;
/** The arguments that the fake `systemd-run` records before the probe's `true`. */
const scopeFlags = (bytes: number): string => `${scopeProperties(bytes)} --`;

// The ceilings of this machine, with literal fractions, so that a changed share fails.
const half = Math.floor(totalmem() / 2);
const quarter = Math.floor(totalmem() / 4);
const HALF_GIB = (half / 2 ** 30).toFixed(2);
/** What the fake `systemd-run` records for the probe under `bytes`. */
const probe = (bytes: number): string => `${scopeFlags(bytes)} true`;
/** The heap that the command's Node processes get under `bytes`, in MiB. */
const heapOf = (bytes: number): number =>
  Math.min(Math.floor(bytes / 2 ** 20), LARGEST_NODE_HEAP_MIB);
/** What the fake `systemd-run` records before the command, for `bytes`. */
const commandFlags = (bytes: number): string =>
  `${scopeProperties(bytes)} -E NODE_OPTIONS=--max-old-space-size=${String(heapOf(bytes))} --`;
const NO_CEILING = `[lock] No memory ceiling here (systemd-run ended with status 1: ${BUS}): running the command without one.\n`;

describe('the memory ceiling', () => {
  it.each([
    [MACHINE, 'whole-project', 8_257_730_560],
    [MACHINE, 'narrow', 4_128_865_280],
    [ODD, 'whole-project', 8_000_000_001],
    [ODD, 'narrow', 4_000_000_000],
  ] as const)('gives %i bytes of memory a %s ceiling of %i bytes', (installed, scope, bytes) => {
    expect(ceilingFor(scope, installed).bytes).toBe(bytes);
  });

  it.each([
    [MACHINE, 'whole-project', 4096],
    [MACHINE, 'narrow', 3937],
    [ODD, 'narrow', 3814],
    [SMALL, 'whole-project', 4096],
    [SMALL, 'narrow', 2048],
  ] as const)(
    'gives the Node processes of a %s-byte %s ceiling a heap of %i MiB',
    (installed, scope, mib) => {
      expect(heapFor(ceilingFor(scope, installed))).toBe(mib);
    },
  );

  it.each([
    ['no options of its own', undefined],
    ['empty options of its own', ''],
  ])(
    'starts the command under the ceiling, word for word, only when the probe grants it, for a caller with %s',
    (_caller, callerOptions) => {
      // The options of the process that computes the line are not the caller's: a run
      // under the ceiling of this very wrapper holds the heap of its own scope there.
      vi.stubEnv('NODE_OPTIONS', '--max-old-space-size=4096');
      const ceiling = ceilingFor('whole-project', MACHINE);
      const command = ['vitest', 'run', 'src/lib/foo'];

      expect(commandLine(limitOf(ceiling, GRANTED), command, callerOptions)).toStrictEqual(
        'systemd-run --user --scope -q -p MemoryMax=8257730560 -p MemorySwapMax=0 -p OOMPolicy=kill -E NODE_OPTIONS=--max-old-space-size=4096 -- vitest run src/lib/foo'.split(
          ' ',
        ),
      );
      expect(commandLine(limitOf(ceiling, FAILED), command, callerOptions)).toStrictEqual(command);
      expect(commandLine(limitOf(ceiling, MISSING), command, callerOptions)).toStrictEqual(command);
    },
  );

  it("puts the caller's own Node options after the heap of the ceiling, so that its own heap wins", () => {
    const ceiling = ceilingFor('narrow', MACHINE);
    const own = '--enable-source-maps --max-old-space-size=1000';

    expect(commandLine(limitOf(ceiling, GRANTED), ['eslint', '.'], own)).toStrictEqual([
      'systemd-run',
      ...'--user --scope -q -p MemoryMax=4128865280 -p MemorySwapMax=0 -p OOMPolicy=kill -E'.split(
        ' ',
      ),
      `NODE_OPTIONS=--max-old-space-size=3937 ${own}`,
      '--',
      'eslint',
      '.',
    ]);
  });

  it.each<[string, Partial<ProbeRun>, Probe]>([
    ['an exit with status 0', {}, GRANTED],
    [
      'an exit with status 1 and two lines of errors',
      { status: 1, stderr: `${BUS}\nsecond line\n` },
      FAILED,
    ],
    [
      'an exit with status 1 and no error output',
      { status: 1 },
      { ok: false, error: 'systemd-run ended with status 1', missing: false },
    ],
    [
      'an end by SIGTERM',
      { status: null, signal: 'SIGTERM' },
      { ok: false, error: 'systemd-run was ended by SIGTERM', missing: false },
    ],
    [
      'a missing program',
      { status: null, error: spawnError('ENOENT', 'Executable not found in $PATH: "systemd-run"') },
      MISSING,
    ],
    [
      'a program that cannot start',
      { status: null, error: spawnError('EACCES', 'EACCES: permission denied') },
      { ok: false, error: 'systemd-run cannot start: EACCES: permission denied', missing: false },
    ],
    [
      'no answer in time',
      {
        status: null,
        signal: 'SIGTERM',
        error: spawnError('ETIMEDOUT', 'spawnSync systemd-run ETIMEDOUT'),
      },
      { ok: false, error: 'systemd-run gave no answer within 5 seconds', missing: false },
    ],
  ])('reads the probe that ends with %s', (_end, run, found) => {
    expect(readProbe(probeRun(run))).toStrictEqual(found);
  });

  it.each([
    { installed: MACHINE, scope: 'whole-project', size: '7.69 GiB', share: 'half' },
    { installed: MACHINE, scope: 'narrow', size: '3.85 GiB', share: 'a quarter' },
    { installed: ODD, scope: 'whole-project', size: '7.45 GiB', share: 'half' },
    { installed: ODD, scope: 'narrow', size: '3.73 GiB', share: 'a quarter' },
  ] as const)(
    'writes the lines of a ceiling on $installed bytes for a $scope command',
    ({ installed, scope, size, share }) => {
      const ceiling = ceilingFor(scope, installed);

      expect(noticeFor(limitOf(ceiling, GRANTED), true)).toBe(
        `[lock] Memory ceiling: ${size}, ${share} of the installed memory, without swap.`,
      );
      expect(noticeFor(limitOf(ceiling, FAILED), false)).toBe(
        `[lock] No memory ceiling here (systemd-run ended with status 1: ${BUS}): running the command without one.`,
      );
      expect(killNotice(limitOf(ceiling, GRANTED))).toBe(
        `[lock] The command was ended by SIGKILL under its memory ceiling of ${size} (${share} of the installed memory, without swap): the system ends a command that passes its ceiling, and nothing else. Find what grows, such as an endless read or a copy per test; never raise the ceiling.`,
      );
      expect(killNotice(limitOf(ceiling, FAILED))).toBeUndefined();
    },
  );

  it.each<{ name: string; found: Probe; isAsked: boolean; line: string | undefined }>([
    {
      name: 'granted',
      found: GRANTED,
      isAsked: true,
      line: '[lock] Memory ceiling: 7.69 GiB, half of the installed memory, without swap.',
    },
    { name: 'granted', found: GRANTED, isAsked: false, line: undefined },
    {
      name: 'missing',
      found: MISSING,
      isAsked: true,
      line: '[lock] No memory ceiling here (systemd-run is missing): running the command without one.',
    },
    { name: 'missing', found: MISSING, isAsked: false, line: undefined },
    { name: 'failed', found: FAILED, isAsked: true, line: NO_CEILING.trimEnd() },
    { name: 'failed', found: FAILED, isAsked: false, line: NO_CEILING.trimEnd() },
  ])('prints, for a probe $name, asked $isAsked, the line $line', ({ found, isAsked, line }) => {
    const ceiling = ceilingFor('whole-project', MACHINE);

    expect(noticeFor(limitOf(ceiling, found), isAsked)).toBe(line);
  });
});

describe('the memory ceiling of the lock wrapper', { timeout: WRAPPER_TEST_TIMEOUT_MS }, () => {
  const narrow = narrowCommands();

  it('probes once, then starts a whole-project command under half of the memory, its output and status unchanged', async () => {
    const outcome = await withLock(
      whole('printf "%s|" "$@"; exit 3', 'src/lib/foo', '--flag'),
      lockFolder(),
    );

    expect(outcome.code).toBe(3);
    expect(outcome.stdout).toBe('src/lib/foo|--flag|');
    expect(outcome.stderr).toBe('');
    expect(outcome.calls).toStrictEqual([
      probe(half),
      `${commandFlags(half)} sh -c printf "%s|" "$@"; exit 3 sh src/lib/foo --flag`,
    ]);
  });

  it.each<[string, readonly string[]]>([
    ['on slot 2', []],
    ['on slot 1 while slot 2 is held', [LOCK_2]],
  ])('starts a narrow command %s under a quarter of the memory', async (_slot, held) => {
    const folder = lockFolder();
    await Promise.all(held.map(async (lock) => holdLikeOlderWrapper(folder, lock)));
    const command = narrow('exit 0');

    const outcome = await withLock(command, folder);

    expect(outcome.code).toBe(0);
    expect(outcome.calls).toStrictEqual([
      probe(quarter),
      `${commandFlags(quarter)} ${command.join(' ')}`,
    ]);
  });

  it.each([
    ['', {}],
    [' even when asked', { EGOSCOPE_LOCK_VERBOSE: '1' }],
  ])(
    'runs the command without a ceiling when the probe fails, and says so once%s',
    async (_asked, extra) => {
      const outcome = await withLock(whole('echo out; exit 5'), lockFolder(), {
        EGOSCOPE_TEST_SCOPE: 'refused',
        ...extra,
      });

      expect(outcome.code).toBe(5);
      expect(outcome.stdout).toBe('out\n');
      expect(outcome.stderr).toBe(NO_CEILING);
      expect(outcome.calls).toStrictEqual([probe(half)]);
    },
  );

  it('ends a probe that gives no answer at its time limit and runs the command without a ceiling', async () => {
    const outcome = await withLock(whole('echo out; exit 5'), lockFolder(), {
      EGOSCOPE_TEST_SCOPE: 'slow',
    });

    expect(outcome.code).toBe(5);
    expect(outcome.stdout).toBe('out\n');
    expect(outcome.stderr).toBe(
      '[lock] No memory ceiling here (systemd-run gave no answer within 5 seconds): running the command without one.\n',
    );
    expect(outcome.calls).toStrictEqual([probe(half)]);
  });

  it('names the ceiling only when asked', async () => {
    const verbose = await withLock(whole('exit 0'), lockFolder(), { EGOSCOPE_LOCK_VERBOSE: '1' });

    expect(verbose.code).toBe(0);
    expect(verbose.stderr).toBe(
      `[lock] Memory ceiling: ${HALF_GIB} GiB, half of the installed memory, without swap.\n`,
    );
    expect(verbose.calls).toHaveLength(2);
  });

  it('ends a program that cannot be found under the ceiling with the status 1 of systemd-run', async () => {
    const outcome = await withLock([MISSING_PROGRAM], lockFolder());

    expect(outcome.code).toBe(1);
    expect(outcome.stderr).toBe(
      `Failed to find executable ${MISSING_PROGRAM}: No such file or directory\n`,
    );
  });

  it.each([
    ['in CI', { CI: 'true' }],
    ['inside a run that holds a slot', { EGOSCOPE_LOCK_HELD: '1' }],
  ])('neither probes nor bounds a run %s', async (_run, extra) => {
    const outcome = await withLock(whole('exit 4'), lockFolder(), {
      EGOSCOPE_LOCK_VERBOSE: '1',
      ...extra,
    });

    expect(outcome.code).toBe(4);
    expect(outcome.stderr).toBe('');
    expect(outcome.calls).toStrictEqual([]);
  });

  it('keeps the wait in line out of the ceiling', async () => {
    const folder = lockFolder();
    const holder = start(whole('exec cat'), folder);
    await untilHeld(folder);
    const waiter = start(whole('exit 0'), folder);
    await untilWaiting(waiter);

    const whileWaiting = waiter.calls();
    holder.child.stdin.end();
    const outcome = await waiter.outcome;
    await holder.outcome;

    expect(whileWaiting).toStrictEqual([probe(half)]);
    expect(outcome.code).toBe(0);
    expect(outcome.calls).toStrictEqual([probe(half), `${commandFlags(half)} sh -c exit 0 sh`]);
  });

  it.each([
    {
      end: 'ended by SIGKILL under the ceiling',
      script: 'kill -KILL $$',
      extra: {},
      code: 137,
      line: 'kill',
    },
    {
      end: 'ended by SIGKILL without a ceiling',
      script: 'kill -KILL $$',
      extra: { EGOSCOPE_TEST_SCOPE: 'refused' },
      code: 137,
      line: 'refused',
    },
    {
      end: 'ended by SIGTERM under the ceiling',
      script: 'kill -TERM $$',
      extra: {},
      code: 143,
      line: 'none',
    },
    {
      end: 'that exits with 137 by itself',
      script: 'exit 137',
      extra: {},
      code: 137,
      line: 'none',
    },
  ] as const)('reports a command $end', async ({ script, extra, code, line }) => {
    const outcome = await withLock(whole(script), lockFolder(), extra);
    const lines = {
      kill: `[lock] The command was ended by SIGKILL under its memory ceiling of ${HALF_GIB} GiB (half of the installed memory, without swap): the system ends a command that passes its ceiling, and nothing else. Find what grows, such as an endless read or a copy per test; never raise the ceiling.\n`,
      refused: NO_CEILING,
      none: '',
    };

    expect(outcome.code).toBe(code);
    expect(outcome.stderr).toBe(lines[line]);
  });

  it.each([
    ['', {}, ''],
    [' after its own', { NODE_OPTIONS: '--enable-source-maps' }, ' --enable-source-maps'],
  ])(
    'gives the Node processes of a command under the ceiling their heap%s',
    async (_own, extra, own) => {
      const outcome = await withLock(whole('printf "%s" "$NODE_OPTIONS"'), lockFolder(), extra);

      expect(outcome.code).toBe(0);
      expect(outcome.stdout).toBe(`--max-old-space-size=${String(heapOf(half))}${own}`);
    },
  );

  it('leaves the Node options of a command that runs without a ceiling as they are', async () => {
    const outcome = await withLock(whole('printf "%s" "$NODE_OPTIONS"'), lockFolder(), {
      EGOSCOPE_TEST_SCOPE: 'refused',
      NODE_OPTIONS: '--enable-source-maps',
    });

    expect(outcome.code).toBe(0);
    expect(outcome.stdout).toBe('--enable-source-maps');
  });

  it('neither probes nor bounds a run that finds no git directory', async () => {
    const folder = lockFolder();
    const bin = path.join(folder, 'bin');
    mkdirSync(bin);
    writeFileSync(path.join(bin, 'git'), '#!/bin/sh\nexit 128\n', { mode: EXECUTABLE });

    const outcome = await withLock(whole('printf "%s" "$NODE_OPTIONS"; exit 6'), folder, {
      EGOSCOPE_LOCK_DIR: '',
      EGOSCOPE_LOCK_VERBOSE: '1',
      PATH: `${bin}:${process.env['PATH'] ?? ''}`,
    });

    expect(outcome.code).toBe(6);
    expect(outcome.stdout).toBe('');
    expect(outcome.stderr).toBe(
      '[lock] No git directory or no flock here: running without the shared lock.\n',
    );
    expect(outcome.calls).toStrictEqual([]);
  });

  it('runs the command without a ceiling when no slot it may take can be locked', async () => {
    const folder = lockFolder();
    mkdirSync(path.join(folder, LOCK));

    const outcome = await withLock(whole('printf "%s" "$NODE_OPTIONS"; exit 6'), folder);

    expect(outcome.code).toBe(6);
    expect(outcome.stdout).toBe('');
    expect(outcome.stderr).toContain(
      `[lock] Cannot lock ${path.join(folder, LOCK)}: running without the shared lock.\n`,
    );
    expect(outcome.calls).toStrictEqual([probe(half)]);
  });

  it('passes SIGTERM on to a command that runs without a ceiling', async () => {
    const folder = lockFolder();
    const [started, cleaned] = [path.join(folder, 'started'), path.join(folder, 'cleaned')];
    const script = [
      'trap \'kill "$pid"; sleep 0.5; touch "$2"; exit 42\' TERM',
      'sleep 10 & pid=$!',
      'touch "$1"',
      'wait "$pid"',
    ].join('\n');
    const run = start(whole(script, started, cleaned), folder, { EGOSCOPE_TEST_SCOPE: 'refused' });
    await until(() => existsSync(started));

    run.child.kill('SIGTERM');
    const outcome = await run.outcome;

    expect(outcome.code).toBe(42);
    expect(existsSync(cleaned)).toBe(true);
    expect(outcome.calls).toStrictEqual([probe(half)]);
  });
});

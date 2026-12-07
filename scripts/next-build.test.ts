// Proves that the build guard finds every warning of whole-project tracing in a build's
// output, and that the script fails the build on them alone: it runs the script with a
// stand-in `next`, an executable placed first on the PATH of the child process, which
// prints a given output, records its arguments and exits with a given status.
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { describe, expect, it, onTestFinished } from 'vitest';

import { wholeProjectTraces } from './next-build';

const GUARD = path.join(import.meta.dirname, 'next-build.ts');
// Each run starts Bun once, on a machine that other runs may share.
const TIMEOUT_MS = 30_000;
const FIRST = './src/lib/db/test-database.ts:122:36';
const SECOND = './src/lib/db/test-database.ts:350:11';
const SUCCESS = '✓ next build: nothing traces the whole project.\n';
const CLOSING =
  `✖ next build: 2 × "causes tracing of the whole project", at ${FIRST}, ${SECOND}. ` +
  "Scope the path to its folder, or keep the code that only tests need out of the app's " +
  'server code; the import trace above each warning leads to the file that loads it.\n';

// The output of a build on main before the paths of the test database were scoped, its
// color codes removed: what comes before the two warnings of whole-project tracing, which
// holds the known warning of instrumentation, the two warnings, and what follows them.
const HEAD = `▲ Next.js 16.4.6 (Turbopack)
- Cache Components enabled

  Creating an optimized production build ...
✓ Generating static pages using 7 workers (63/63) in 3.0s
Turbopack build encountered 3 warnings:
./src/instrumentation.ts:22:3
Warning: A Node.js API is used (process.exit at line: 22) which is not supported in the Edge Runtime.
    Learn more: https://nextjs.org/docs/api-reference/edge-runtime
  20 |   // and its build says so in a warning: the app runs no code on the Edge runtime.
> 22 |   process.exit(REFUSED);
     |   ^^^^^^^^^^^^
  23 | }

Ecmascript file had an error

Import trace:
  App Route:
    ./src/instrumentation.ts
    ./src/lib/db/test-database.ts
    ./src/lib/db/index.ts
    ./src/app/api/test/seed/route.ts


`;
const IMPORT_TRACES = `Import traces:
  App Route:
    ./src/lib/db/test-database.ts
    ./src/lib/db/index.ts
    ./src/app/api/test/seed/route.ts

  Middleware:
    ./src/lib/db/test-database.ts
    ./src/lib/db/index.ts
    ./src/lib/auth/account.ts
    ./src/lib/auth/index.ts
    ./src/proxy.ts

  Server Component:
    ./src/lib/db/test-database.ts
    ./src/lib/db/index.ts
    ./src/lib/auth/requests.ts
    ./src/app/(auth)/log-in/log-in-screen.tsx
    ./src/app/(auth)/log-in/page.tsx


`;
const ADVICE = `Static analysis determined that this filesystem access causes the whole project to be traced and included in the output.
This is usually unintentional and leads to all source files (including the public folder) to be deployed as part of the server code.
This can slow down deployments or lead to failures when size limits are exceeded.
To resolve this, you can
- make sure the path is statically scoped to some subfolder, for example path.join(process.cwd(), 'data', bar), or
- only use them in development, or
- opt out by adding an ignore comment to the highlighted call: path.join(/*turbopackIgnore: true*/ ...), or
- remove them.

`;
const TRACING_WARNINGS = `${FIRST}
Warning: Dynamic filesystem access causes tracing of the whole project
  121 |   const files = [
> 122 |     ...MANIFESTS.map((manifest) => path.join(process.cwd(), ...manifest)),
      |                                    ^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^
  123 |     path.join(config.migrationsFolder, ...JOURNAL),

${ADVICE}${IMPORT_TRACES}${SECOND}
Warning: Dynamic filesystem access causes tracing of the whole project
  349 | const fileDatabases = testDatabases({
> 350 |   folder: path.join(process.cwd(), ...TEMPLATE_FOLDER),
      |           ^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^
  351 |   key: templateKey,

${ADVICE}${IMPORT_TRACES}`;
const TAIL = `  Finalizing page optimization ...

Route (app)
┌ ◐ /
└ ƒ /api/test/seed
`;
const WARNED = `${HEAD}${TRACING_WARNINGS}${TAIL}`;
// The same build without the two warnings, where the known one of instrumentation stays.
const CLEAN = `${HEAD}${TAIL}`;
// The build of a first cure, which wrote out the paths of the manifests and of the template
// folder but still read the journal through the migrations folder of `migrationConfig()`:
// one warning of whole-project tracing is left.
const LEFT = './src/lib/db/test-database.ts:122:64';
const ONE_WARNING = `${HEAD.replace('encountered 3 warnings', 'encountered 2 warnings')}${LEFT}
Warning: Dynamic filesystem access causes tracing of the whole project
  121 |   ];
> 122 |   const contents = await Promise.all(files.map(async (file) => readFile(file)));
      |                                                                ^^^^^^^^^^^^^^
  123 |   const hash = createHash(HASH);

${ADVICE}${IMPORT_TRACES}${TAIL}`;

type StandIn = Readonly<{ folder: string; env: NodeJS.ProcessEnv }>;

/**
 * A folder, removed when the test ends, that holds a stand-in `next` running the shell
 * lines `body`, and the environment that puts it first on the PATH.
 */
function standIn(body: readonly string[]): StandIn {
  const folder = mkdtempSync(path.join(tmpdir(), 'egoscope-next-build-'));
  onTestFinished(() => {
    rmSync(folder, { recursive: true, force: true });
  });
  const next = path.join(folder, 'next');
  writeFileSync(
    next,
    ['#!/bin/sh', `printf '%s' "$*" > '${folder}/arguments'`, ...body, ''].join('\n'),
  );
  chmodSync(next, 0o755);
  return {
    folder,
    env: { ...process.env, PATH: `${folder}${path.delimiter}${process.env['PATH'] ?? ''}` },
  };
}

/**
 * A stand-in `next` that prints `chunks` on `stream`, one after the other with a pause
 * between them, so that each reaches the guard as a chunk of its own, then exits with
 * `status`.
 */
function printing(chunks: readonly string[], stream: 'stdout' | 'stderr', status: number): StandIn {
  const prints = chunks.map(
    (_, index) =>
      `cat "$(dirname "$0")/chunk-${String(index)}"${stream === 'stderr' ? ' >&2' : ''}`,
  );
  const built = standIn([prints.join('\nsleep 0.2\n'), `exit ${String(status)}`]);
  for (const [index, chunk] of chunks.entries()) {
    writeFileSync(path.join(built.folder, `chunk-${String(index)}`), chunk);
  }
  return built;
}

/** What the guard prints and its status, run with `args` against `next`. */
function guard(next: StandIn, args: readonly string[] = []) {
  const result = spawnSync('bun', [GUARD, ...args], { env: next.env, encoding: 'utf8' });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

describe('wholeProjectTraces', () => {
  it('gives the location of each warning of whole-project tracing, in order', () => {
    expect(wholeProjectTraces(WARNED)).toStrictEqual([FIRST, SECOND]);
  });

  it('gives nothing for a build whose other warnings trace no whole project', () => {
    expect(wholeProjectTraces(CLEAN)).toStrictEqual([]);
  });

  it('finds a warning whose location and title are written in colors', () => {
    const output = `\u{1B}[4m${FIRST}\u{1B}[24m\n\u{1B}[33mWarning\u{1B}[39m: Dynamic filesystem access causes tracing of the \u{1B}[1mwhole project\u{1B}[22m\n`;

    expect(wholeProjectTraces(output)).toStrictEqual([FIRST]);
  });

  it('reads lines that end with a carriage return as the build wrote them', () => {
    expect(wholeProjectTraces(WARNED.replaceAll('\n', '\r\n'))).toStrictEqual([FIRST, SECOND]);
  });

  it('finds a warning of the family whatever the title says before the phrase', () => {
    expect(
      wholeProjectTraces(
        './x.ts:1:1\nWarning: Dynamic require causes tracing of the whole project\n',
      ),
    ).toStrictEqual(['./x.ts:1:1']);
  });

  it('says so when the build printed nothing before the title', () => {
    expect(
      wholeProjectTraces(
        'Warning: Dynamic filesystem access causes tracing of the whole project\n',
      ),
    ).toStrictEqual(['an unknown location']);
  });
});

describe('the build guard', { timeout: TIMEOUT_MS }, () => {
  it('fails a build that warned on stdout, after its output, with both locations', () => {
    expect(guard(printing([WARNED], 'stdout', 0))).toStrictEqual({
      status: 1,
      stdout: WARNED,
      stderr: CLOSING,
    });
  });

  it('fails a build that warned on stderr, after its output, with both locations', () => {
    expect(guard(printing([WARNED], 'stderr', 0))).toStrictEqual({
      status: 1,
      stdout: '',
      stderr: `${WARNED}${CLOSING}`,
    });
  });

  it('fails a build that printed a single warning, with its location', () => {
    expect(guard(printing([ONE_WARNING], 'stdout', 0))).toStrictEqual({
      status: 1,
      stdout: ONE_WARNING,
      stderr:
        `✖ next build: 1 × "causes tracing of the whole project", at ${LEFT}. ` +
        "Scope the path to its folder, or keep the code that only tests need out of the app's " +
        'server code; the import trace above each warning leads to the file that loads it.\n',
    });
  });

  it('reads a title line that reaches it in two chunks as one line', () => {
    const cut = WARNED.indexOf('the whole project');
    const chunks = [WARNED.slice(0, cut), WARNED.slice(cut)];

    expect(guard(printing(chunks, 'stdout', 0))).toStrictEqual({
      status: 1,
      stdout: WARNED,
      stderr: CLOSING,
    });
  });

  it('passes a clean output through unchanged and succeeds', () => {
    expect(guard(printing([CLEAN], 'stdout', 0))).toStrictEqual({
      status: 0,
      stdout: `${CLEAN}${SUCCESS}`,
      stderr: '',
    });
  });

  it('exits with the status of a build that failed, whatever it printed', () => {
    expect(guard(printing([WARNED], 'stdout', 3))).toStrictEqual({
      status: 3,
      stdout: WARNED,
      stderr: '',
    });
  });

  it('passes build and its own arguments to next', () => {
    const next = printing([CLEAN], 'stdout', 0);

    expect(guard(next, ['--debug', '--no-lint']).status).toBe(0);
    expect(readFileSync(path.join(next.folder, 'arguments'), 'utf8')).toBe(
      'build --debug --no-lint',
    );
  });

  it.each(['SIGINT', 'SIGTERM', 'SIGHUP'] as const)(
    'passes %s on to the build, then exits with 1',
    async (signal) => {
      const next = standIn(["printf 'started\\n'", 'exec sleep 30']);
      const child = spawn('bun', [GUARD], { env: next.env });
      await once(child.stdout, 'data');

      child.kill(signal);
      // The status and the signal of the guard: a guard that the signal stopped has no status.
      const closed: unknown[] = await once(child, 'close');

      expect(closed).toStrictEqual([1, null]);
    },
  );
});

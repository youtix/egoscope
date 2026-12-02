/**
 * The app's build: runs `next build` with the arguments it is given, passes the
 * build's output through as it comes, and fails when the build printed a warning
 * that something traces the whole project, such as Turbopack's "Dynamic filesystem
 * access causes tracing of the whole project". Such a trace puts every file of the
 * checkout (src/, docs/, scripts/, data/, e2e/, reports/) into the server code of
 * the app, which a function on Vercel's free plan cannot hold. Run with
 * `bun scripts/next-build.ts [args]`: `bun run build`, `vercel-build` and the
 * hermetic servers of the end-to-end tests build through it.
 *
 * When `next build` fails, the guard exits with its status, or with 1 when a signal
 * killed it. The termination signals that the guard receives, from the lock wrapper
 * for one, are passed on to the build, so that none outlives the guard.
 */
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { stripVTControlCharacters } from 'node:util';

// The phrase of every warning of the family, once the colors of the line are removed:
// Turbopack 16.4 has one title of it, "Dynamic filesystem access causes tracing of the
// whole project", and the phrase also catches any other.
const WHOLE_PROJECT = 'causes tracing of the whole project';
// What a warning gives as its location when the build printed nothing before its title.
const UNKNOWN_LOCATION = 'an unknown location';
const FAILED = 1;
const FORWARDED_SIGNALS: readonly NodeJS.Signals[] = ['SIGINT', 'SIGTERM', 'SIGHUP'];

type Build = Readonly<{ status: number | null; stdout: string; stderr: string }>;

/**
 * The location of each warning of whole-project tracing in `output`, a build's
 * output, in order: the line that the build prints just before the warning's title,
 * such as `./src/lib/db/test-database.ts:122:36`.
 */
export function wholeProjectTraces(output: string): readonly string[] {
  const lines = stripVTControlCharacters(output).split(/\r?\n/u);
  const locations: string[] = [];
  for (const [index, line] of lines.entries()) {
    if (line.includes(WHOLE_PROJECT)) {
      locations.push(lines[index - 1]?.trim() ?? UNKNOWN_LOCATION);
    }
  }
  return locations;
}

/** The line that ends a build that printed warnings of whole-project tracing at `locations`. */
function closingLine(locations: readonly string[]): string {
  return (
    `✖ next build: ${String(locations.length)} × "${WHOLE_PROJECT}", at ${locations.join(', ')}. ` +
    "Scope the path to its folder, or keep the code that only tests need out of the app's " +
    'server code; the import trace above each warning leads to the file that loads it.'
  );
}

/** Runs `next build args`, passing its output through and keeping it, stream by stream. */
async function runNextBuild(args: readonly string[]): Promise<Build> {
  const child = spawn('next', ['build', ...args], { stdio: ['inherit', 'pipe', 'pipe'] });
  const forward = (signal: NodeJS.Signals): void => {
    child.kill(signal);
  };
  for (const signal of FORWARDED_SIGNALS) {
    process.on(signal, forward);
  }
  const stdout: Buffer[] = [];
  const stderr: Buffer[] = [];
  child.stdout.on('data', (chunk: Buffer) => {
    process.stdout.write(chunk);
    stdout.push(chunk);
  });
  child.stderr.on('data', (chunk: Buffer) => {
    process.stderr.write(chunk);
    stderr.push(chunk);
  });
  // The output is read once the build has ended, whole, so that a line or a character
  // that two chunks share is read as one.
  return new Promise((resolve, reject) => {
    child.on('error', reject);
    child.on('close', (status) => {
      for (const signal of FORWARDED_SIGNALS) {
        process.off(signal, forward);
      }
      resolve({
        status,
        stdout: Buffer.concat(stdout).toString('utf8'),
        stderr: Buffer.concat(stderr).toString('utf8'),
      });
    });
  });
}

async function main(args: readonly string[]): Promise<number> {
  const build = await runNextBuild(args);
  if (build.status !== 0) {
    return build.status ?? FAILED;
  }
  const locations = [...wholeProjectTraces(build.stdout), ...wholeProjectTraces(build.stderr)];
  if (locations.length > 0) {
    console.error(closingLine(locations));
    return FAILED;
  }
  console.info('✓ next build: nothing traces the whole project.');
  return 0;
}

if (
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  process.exitCode = await main(process.argv.slice(2));
}

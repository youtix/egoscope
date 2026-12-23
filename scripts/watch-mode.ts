/**
 * The watch, UI and dev-server modes that scripts/with-lock.ts refuses, since each would
 * hold a slot of the lock until someone stops it: moved here from the wrapper unchanged,
 * so that the wrapper keeps room for its wait for memory.
 */
import path from 'node:path';

// `-w` is the short form of `--watch` for Vitest and tsc.
const WATCH_FLAGS: ReadonlySet<string> = new Set(['--watch', '-w', '--ui', '--hot']);
const VITEST_ONE_SHOT: ReadonlySet<string> = new Set(['run', 'list']);

/** Says whether the words from `index` on start Vitest in watch mode. */
const isVitestWatch = (words: readonly string[], index: number): boolean =>
  path.basename(words[index] ?? '') === 'vitest' &&
  !VITEST_ONE_SHOT.has(words[index + 1] ?? '') &&
  !words.includes('--run');

/** Names the watch, UI or dev-server mode that `command` would start, if any. */
export function watchMode(command: readonly string[]): string | undefined {
  // Splitting on spaces also reads the tools that `sh -c '…'` starts.
  const words = command.flatMap((argument) => argument.split(/\s+/u));
  const flag = words.find((word) => WATCH_FLAGS.has(word));
  if (flag !== undefined) {
    return `the ${flag} flag`;
  }
  if (words.some((_word, index) => isVitestWatch(words, index))) {
    return '`vitest` without `run`';
  }
  const isDevServer = words.some(
    (word, index) => path.basename(word) === 'next' && words[index + 1] === 'dev',
  );
  return isDevServer ? '`next dev`' : undefined;
}

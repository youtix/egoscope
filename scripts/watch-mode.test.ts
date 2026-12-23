import { describe, expect, it } from 'vitest';

import { watchMode } from './watch-mode';

describe('the watch modes that the lock wrapper refuses', () => {
  it.each([
    [['vitest'], '`vitest` without `run`'],
    [['node_modules/.bin/vitest', 'related', 'src/lib/a.ts'], '`vitest` without `run`'],
    [['sh', '-c', 'next typegen && vitest'], '`vitest` without `run`'],
    [['vitest', 'run', '--watch'], 'the --watch flag'],
    [['vitest', 'run', '-w'], 'the -w flag'],
    [['vitest', 'run', '--ui'], 'the --ui flag'],
    [['tsc', '--noEmit', '--watch'], 'the --watch flag'],
    [['bun', '--hot', 'scripts/server.ts'], 'the --hot flag'],
    [['next', 'dev'], '`next dev`'],
  ])('refuses %j, which starts %s', (command, mode) => {
    expect(watchMode(command)).toBe(mode);
  });

  it.each([
    [['vitest', 'run', '--coverage']],
    [['vitest', 'related', '--run', 'src/lib/a.ts']],
    [['vitest', 'list']],
    [['next', 'build']],
    [['sh', '-c', 'next typegen && tsc --noEmit']],
    [['eslint', 'vitest.config.ts']],
  ])('accepts %j, which ends by itself', (command) => {
    expect(watchMode(command)).toBeUndefined();
  });
});

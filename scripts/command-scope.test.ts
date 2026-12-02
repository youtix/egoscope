import { describe, expect, it, vi } from 'vitest';

import { commandScope } from './command-scope';

import type { ListTestFiles } from './command-scope';

// The folder that the commands of the tables run in: the project's root.
const CWD = '/work/tree';
// The test files of the project, as git lists them from its root.
const FILES = [
  'src/lib/a.test.ts',
  'src/lib/b.test.ts',
  'src/lib/date-time.test.ts',
  'src/lib/time/clock.test.ts',
  'src/lib/time/zones.test.ts',
  'scripts/with-lock.test.ts',
  'scripts/command-scope.test.ts',
];
const A = 'src/lib/a.test.ts';

/** A lister that gives `files` as the test files of the project whose root is CWD. */
const listing =
  (files: readonly string[] = FILES): ListTestFiles =>
  () => ({ root: CWD, files });

describe('commandScope', () => {
  it.each([
    [['eslint', 'src/lib/time']],
    [['eslint', 'src/lib/time/', 'scripts/with-lock.ts']],
    [['node_modules/.bin/eslint', '--max-warnings', '0', 'src/lib/time', 'scripts/with-lock.ts']],
    [['/usr/local/bin/eslint', 'src/app/players', '--fix']],
    [['eslint', '--max-warnings=0', 'src/lib/time']],
    [['eslint', '--', 'src/lib/time']],
    [['eslint', '--fix', '--', '--odd-name.ts']],
    [['eslint', '/work/tree/src/lib/time']],
    [['eslint', 'src/lib/**/*.ts']],
    [['eslint', '--concurrency', 'off', 'src/lib/time']],
    [['eslint', '--concurrency=1', 'src/lib/time']],
  ])('runs %j beside a whole-project command', (command) => {
    expect(commandScope(command, CWD, listing())).toBe('narrow');
  });

  it.each<[string[], string[]]>([
    [['vitest', 'run', A], FILES],
    [['node_modules/.bin/vitest', 'run', A, '-t', 'one name'], FILES],
    [['bun', 'x', 'vitest', 'run', A, '--reporter=dot'], FILES],
    [['bunx', 'vitest', 'run', A], FILES],
    [['vitest', 'run', `${CWD}/${A}`], FILES],
    [['node_modules/.bin/vitest', 'run', 'scripts/with-lock.test.ts'], FILES],
    [['vitest', 'run', '-t', 'clock', A, '--silent'], FILES],
    [['vitest', 'run', '--reporter', 'dot', '--testNamePattern=one', A], FILES],
    [['vitest', 'run', '--testNamePattern', 'clock', '-t=one', '--silent=passed-only', A], FILES],
    [
      ['vitest', 'run', 'a.test.ts'],
      ['src/lib/a.test.ts', 'src/lib/b.test.ts'],
    ],
    [
      ['vitest', 'run', 'src/x.test.ts'],
      ['src/x.test.ts', 'src/y.test.tsx'],
    ],
    [
      ['vitest', 'run', 'src/lib/holder.test.ts'],
      ['src/lib/Holder.test.ts', A],
    ],
    [['vitest', 'run', './SRC/lib/a.test.ts'], FILES],
    [
      ['vitest', 'run', '/A.TEST.ts'],
      ['src/lib/a.test.ts', 'src/lib/b.test.ts'],
    ],
    [
      ['vitest', 'run', 'lib/'],
      ['src/lib/a.test.ts', 'src/library.test.ts'],
    ],
    [['vitest', 'run', '/work/tr'], [A]],
    [['vitest', 'run'], [A]],
  ])('runs %j beside a whole-project command when the test files are %j', (command, files) => {
    expect(commandScope(command, CWD, listing(files))).toBe('narrow');
  });

  it.each([
    [['eslint']],
    [['eslint', '.']],
    [['eslint', './']],
    [['eslint', '--max-warnings', '0', '.']],
    [['eslint', '--max-warnings', '0']],
    [['eslint', 'src/lib/time', '.']],
    [['eslint', 'src/lib/time', '--fix', '.']],
    [['eslint', 'src/lib/time', '--cache', '.']],
    [['eslint', 'src/lib/time', '--', '.']],
    [['eslint', 'src/lib/time', 'src/..']],
    [['eslint', 'src/lib/time', '..']],
    [['eslint', 'src/lib/time', '/work/tree']],
    [['eslint', 'src/lib/time', '/']],
    [['eslint', 'src/lib/time', '**/*.ts']],
    [['eslint', 'src/lib/time', '{src,scripts}/**']],
    [['eslint', '--fix', 'src/lib/time']],
    [['eslint', '--concurrency', 'auto', 'src/lib/time']],
    [['eslint', '--concurrency=4', 'src/lib/time']],
    [['eslint', 'src/lib/time', '--concurrency']],
    [['vitest', 'run']],
    [['vitest', 'run', 'src/lib/time']],
    [['vitest', 'list', 'src/lib/db', 'src/lib/env']],
    [['vitest', 'run', '--coverage']],
    [['vitest', 'run', 'src/lib/time', '--coverage']],
    [['vitest', 'run', 'src/lib/time', '--coverage', '--coverage.include=src/lib/time/**']],
    [['vitest', 'run', A, 'src/lib/b.test.ts']],
    [['vitest', 'run', 'src/lib']],
    [['vitest', 'run', 'src/lib/c.test.ts']],
    [['vitest', 'run', A, '--coverage']],
    [['vitest', 'run', A, '--project', 'node']],
    [['vitest', 'run', A, '--maxWorkers=4']],
    [['vitest', 'run', '--', A]],
    [['vitest', 'run', '--silent', A]],
    [['vitest', 'run', '-t', A]],
    [['vitest', A]],
    [['vitest', 'list', A]],
    [['vitest', 'related', A]],
    [['bun', 'x', '--bun', 'vitest', 'run', A]],
    [['npx', 'vitest', 'run', A]],
    [['sh', '-c', `vitest run ${A}`]],
    [['sh', 'probes.sh']],
    [['sh', '-c', 'eslint src/lib/time']],
    [['sh', '-c', 'next typegen && eslint --max-warnings 0 .']],
    [['next', 'build']],
    [['playwright', 'test', 'e2e/players.spec.ts']],
    [['knip', '--treat-config-hints-as-errors']],
    [['tsc', '--noEmit']],
    [['bun', 'scripts/check-changed.ts']],
    [['bun', 'scripts/mutation-run.ts']],
    [['bun', 'run', 'gate:ci']],
    [['bun', 'x', 'eslint', 'src/lib/time']],
    [['my-eslint', 'src/lib/time']],
    [[]],
  ])('treats %j as whole-project', (command) => {
    expect(commandScope(command, CWD, listing())).toBe('whole-project');
  });

  it.each([
    [
      ['vitest', 'run', 'a.test.ts'],
      ['src/lib/a.test.ts', 'src/data.test.ts'],
    ],
    [
      ['vitest', 'run', 'src/x.test.ts'],
      ['src/x.test.ts', 'src/x.test.tsx'],
    ],
    [
      ['vitest', 'run', '/work/tree/src/x.test.ts'],
      ['src/x.test.ts', 'src/x.test.tsx'],
    ],
  ])(
    'treats %j as whole-project when the test files are %j, which it selects both',
    (command, files) => {
      expect(commandScope(command, CWD, listing(files))).toBe('whole-project');
    },
  );

  it('treats a test run of one file outside the project root as whole-project', () => {
    expect(commandScope(['vitest', 'run', 'lib/a.test.ts'], `${CWD}/src`, listing())).toBe(
      'whole-project',
    );
  });

  it('treats a test run of one file as whole-project when the test files cannot be listed', () => {
    expect(commandScope(['vitest', 'run', A], CWD, () => undefined)).toBe('whole-project');
  });

  it.each([
    [['eslint', 'src/lib/time']],
    [['eslint', '.']],
    [['next', 'build']],
    [['vitest', 'run', A, '--coverage']],
    [['vitest', 'list', A]],
    [['sh', '-c', `vitest run ${A}`]],
  ])('does not list the test files for %j', (command) => {
    const lister = vi.fn(listing());

    commandScope(command, CWD, lister);

    expect(lister).not.toHaveBeenCalled();
  });

  it('lists the test files once for a Vitest run that may select one file', () => {
    const lister = vi.fn(listing());

    expect(commandScope(['vitest', 'run', A], CWD, lister)).toBe('narrow');
    expect(lister).toHaveBeenCalledOnce();
  });
});

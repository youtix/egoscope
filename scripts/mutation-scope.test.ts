import path from 'node:path';

import { describe, expect, it } from 'vitest';

import strykerConfig from '../stryker.config';
import { scopeImports } from './mutation-imports';
import { mutatedGlobs, mutationTriggers, PURE_CORE_MODULES, reachedHalves } from './mutation-scope';

import type { ScopeImports } from './mutation-scope';

const ROOT = path.join(import.meta.dirname, '..');
// What the pure core and the configurations of the mutation run import on this tree.
const IMPORTED: ScopeImports = scopeImports(ROOT, []);
// Nothing imported: only the paths of the pure core and of the named setup count.
const NONE: ScopeImports = { setup: new Set(), halves: new Map() };
const STATS_ENGINE = 'src/lib/stats-engine/';
const AI_EXCHANGE = 'src/lib/ai-exchange/';
const BOTH = [STATS_ENGINE, AI_EXCHANGE];

/** What the setup and each half import, as given: `halves` maps a half to its imports. */
const importing = (
  setup: readonly string[],
  halves: Readonly<Record<string, readonly string[]>>,
): ScopeImports => ({
  setup: new Set(setup),
  halves: new Map(Object.entries(halves).map(([half, files]) => [half, new Set(files)])),
});

describe('mutationTriggers', () => {
  it.each([
    'src/lib/stats-engine/game-score.ts',
    'src/lib/stats-engine/game-score.test.ts',
    'src/lib/stats-engine/performance/game-score.ts',
    'src/lib/ai-exchange/research-prompt.ts',
    'src/lib/ai-exchange/checks/research-result.test.ts',
    'stryker.config.ts',
    'scripts/mutation-run.ts',
    'vitest.stryker.config.ts',
    'vitest.config.ts',
    '.github/workflows/mutation.yml',
  ])(
    'runs the mutation tests after a change to %s, in the pure core or the Stryker setup',
    (file) => {
      expect(mutationTriggers(['src/app/page.tsx', file, 'README.md'], NONE)).toStrictEqual([file]);
    },
  );

  it.each([
    'scripts/mutation-scope.ts',
    'scripts/ignored-folders.ts',
    'scripts/generated-files.ts',
    'scripts/route-shells.ts',
    'scripts/vitest-shard.ts',
    'scripts/signal-relay.ts',
  ])('runs them after a change to %s, which a configuration of the run imports', (file) => {
    expect(mutationTriggers([file], IMPORTED)).toStrictEqual([file]);
    expect(mutationTriggers([file], NONE)).toStrictEqual([]);
  });

  it.each([
    'vitest.pinned-clock.ts',
    'vitest.network-guard.ts',
    'vitest.database-guard.ts',
    'vitest.dom-setup.ts',
  ])(
    'runs them after a change to %s, a setup file that a configuration of the run names',
    (file) => {
      expect(mutationTriggers([file], IMPORTED)).toStrictEqual([file]);
      expect(mutationTriggers([file], NONE)).toStrictEqual([]);
    },
  );

  it('runs them after a change to a fixture that a test of the pure core imports', () => {
    const fixture = 'data/fixtures/ai-exchange/extract-json/comment.json';

    expect(mutationTriggers([fixture], IMPORTED)).toStrictEqual([fixture]);
    expect(mutationTriggers([fixture], NONE)).toStrictEqual([]);
  });

  it.each([
    'data/fixtures/telegram/answers.json',
    'data/fixtures/stats-source/season/game-log.json',
    'data/README.md',
  ])('does not run them after a change to %s, which no file of the pure core imports', (file) => {
    expect(mutationTriggers([file], IMPORTED)).toStrictEqual([]);
  });

  it('runs them after a change to tsconfig.json alone, whose paths resolve `@data/`', () => {
    expect(mutationTriggers(['tsconfig.json'], NONE)).toStrictEqual(['tsconfig.json']);
  });

  it('runs them on an upgrade of Stryker, Vitest or fast-check', () => {
    const upgrade = ['package.json', 'bun.lock'];

    expect(mutationTriggers(upgrade, NONE)).toStrictEqual(upgrade);
  });

  it('names every changed path of the scope, in the order of the changes', () => {
    expect(
      mutationTriggers(
        [
          'bun.lock',
          'src/app/page.tsx',
          'data/fixtures/stats-engine/engine-params.json',
          'src/lib/stats-engine/game-score.ts',
          'package.json',
        ],
        IMPORTED,
      ),
    ).toStrictEqual([
      'bun.lock',
      'data/fixtures/stats-engine/engine-params.json',
      'src/lib/stats-engine/game-score.ts',
      'package.json',
    ]);
  });

  it('does not run them when nothing in the scope changed', () => {
    expect(
      mutationTriggers(
        [
          'src/lib/stats-engine-next/game-score.ts',
          'src/lib/env/server-env.ts',
          'src/app/page.tsx',
          '.github/workflows/ci.yml',
          'docs/07-statistiques-de-match.md',
          'scripts/mutation-gate.ts',
          'scripts/mutation-imports.ts',
          'scripts/mutation-scope.test.ts',
          'tsconfig.pure-core.json',
          'database/fixture.json',
        ],
        IMPORTED,
      ),
    ).toStrictEqual([]);
    expect(mutationTriggers([], IMPORTED)).toStrictEqual([]);
  });
});

describe('reachedHalves', () => {
  it.each([
    ['src/lib/stats-engine/game-score.ts', STATS_ENGINE],
    ['src/lib/stats-engine/performance/game-score.test.ts', STATS_ENGINE],
    ['src/lib/ai-exchange/research-prompt.ts', AI_EXCHANGE],
    ['src/lib/ai-exchange/checks/research-result.test.ts', AI_EXCHANGE],
  ])('makes a change to %s, a file of one half, reach %s alone', (file, half) => {
    expect(reachedHalves([file, 'src/app/page.tsx'], NONE)).toStrictEqual([half]);
  });

  it.each([
    ['data/fixtures/ai-exchange/extract-json/comment.json', AI_EXCHANGE],
    ['data/seeds/event-types.json', AI_EXCHANGE],
    ['data/fixtures/stats-engine/engine-params.json', STATS_ENGINE],
    ['data/fixtures/params/registry-keys.json', STATS_ENGINE],
  ])(
    'makes a change to %s, a fixture that only the tests of one half import on this tree, reach %s alone',
    (fixture, half) => {
      expect(reachedHalves([fixture], IMPORTED)).toStrictEqual([half]);
    },
  );

  it.each([
    [['package.json'], NONE],
    [['bun.lock'], NONE],
    [['vitest.stryker.config.ts'], NONE],
    [['tsconfig.json', '.github/workflows/mutation.yml'], NONE],
    [['scripts/vitest-shard.ts'], IMPORTED],
    [['vitest.network-guard.ts'], IMPORTED],
    [['src/lib/ai-exchange/research-prompt.ts', 'bun.lock'], NONE],
  ])('makes a change to %j, of the setup, reach both halves', (changed, imports) => {
    expect(reachedHalves(changed, imports)).toStrictEqual(BOTH);
  });

  it('makes a change to both halves reach both, in the order of PURE_CORE_MODULES', () => {
    const changed = ['src/lib/ai-exchange/research-prompt.ts', 'src/lib/stats-engine/score.ts'];

    expect(reachedHalves(changed, NONE)).toStrictEqual(BOTH);
    expect(BOTH).toStrictEqual(PURE_CORE_MODULES);
  });

  it('makes a change to a fixture that a test of each half imports reach both', () => {
    const shared = 'data/fixtures/shared/teams.json';
    const imports = importing([], { [STATS_ENGINE]: [shared], [AI_EXCHANGE]: [shared] });

    expect(reachedHalves([shared], imports)).toStrictEqual(BOTH);
  });

  it('makes a change to a fixture of one half reach both when a configuration of the run names it too', () => {
    const fixture = 'data/fixtures/stats-engine/engine-params.json';
    const imports = importing([fixture], { [STATS_ENGINE]: [fixture], [AI_EXCHANGE]: [] });

    expect(reachedHalves([fixture], imports)).toStrictEqual(BOTH);
  });

  it('makes a change to a fixture reach a half that imports it, and not a half that does not', () => {
    const fixture = 'data/fixtures/ai-exchange/new.json';

    expect(reachedHalves([fixture], importing([], { [AI_EXCHANGE]: [fixture] }))).toStrictEqual([
      AI_EXCHANGE,
    ]);
    expect(reachedHalves([fixture], importing([], { [STATS_ENGINE]: [] }))).toStrictEqual([]);
  });

  it('reaches no half for a change outside the scope', () => {
    const changed = [
      'src/lib/stats-engine-next/game-score.ts',
      'src/lib/ai-exchanges.ts',
      'data/fixtures/telegram/answers.json',
      'scripts/mutation-gate.ts',
    ];

    expect(reachedHalves(changed, IMPORTED)).toStrictEqual([]);
    expect(reachedHalves([], IMPORTED)).toStrictEqual([]);
  });
});

describe('mutatedGlobs', () => {
  it('gives the non-test files of one half alone, at any depth', () => {
    expect(mutatedGlobs([STATS_ENGINE])).toStrictEqual([
      'src/lib/stats-engine/**/*.ts',
      '!src/lib/stats-engine/**/*.test.ts',
    ]);
    expect(mutatedGlobs([AI_EXCHANGE])).toStrictEqual([
      'src/lib/ai-exchange/**/*.ts',
      '!src/lib/ai-exchange/**/*.test.ts',
    ]);
  });

  it('gives for both halves the `mutate` of stryker.config.ts, in its order', () => {
    expect(mutatedGlobs(PURE_CORE_MODULES)).toStrictEqual([
      'src/lib/stats-engine/**/*.ts',
      'src/lib/ai-exchange/**/*.ts',
      '!src/lib/stats-engine/**/*.test.ts',
      '!src/lib/ai-exchange/**/*.test.ts',
    ]);
    expect(mutatedGlobs(PURE_CORE_MODULES)).toStrictEqual(strykerConfig.mutate);
  });
});

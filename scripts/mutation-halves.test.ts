// Proves the premise on which the mutation gate tests one half of the pure core alone
// (scripts/mutation-scope.ts): neither half imports a file of the other, directly or
// through a file outside both, and no relative specifier of a half names a path outside
// it, so that no test of one half runs a mutant of the other. Lint refuses both today
// (eslint.config.ts); this test keeps the gate exact if a rule ever changes. It reads the
// imports as the mutation scope does (scripts/mutation-imports.ts), in throwaway trees
// and on this tree.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import ts from 'typescript';
import { describe, expect, it, onTestFinished } from 'vitest';

import { pureCoreFiles, pureCoreImports } from './mutation-imports';
import { PURE_CORE_MODULES } from './mutation-scope';

const ROOT = path.join(import.meta.dirname, '..');
// A relative specifier, as the scanner reads one.
const RELATIVE = /^\.\.?(?:\/|$)/u;
// A test on this tree parses every file of the pure core, on a runner that other shards
// and the coverage instrumentation slow down.
const TREE_TIMEOUT_MS = 30_000;

/** A throwaway tree that holds `files` (repository-relative path to text), removed when the test ends. */
function treeWith(files: Readonly<Record<string, string>>): string {
  const root = mkdtempSync(path.join(tmpdir(), 'egoscope-mutation-halves-'));
  onTestFinished(() => {
    rmSync(root, { recursive: true, force: true });
  });
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), text);
  }
  return root;
}

/** The half of the pure core, a folder of PURE_CORE_MODULES, that holds `file`, if any. */
const halfOf = (file: string): string | undefined =>
  PURE_CORE_MODULES.find((half) => file.startsWith(half));

/** The relative specifiers of `file` under `root`: of its imports, re-exports, `import()` and `require`. */
const relativeSpecifiers = (root: string, file: string): readonly string[] =>
  ts
    .preProcessFile(readFileSync(path.join(root, file), 'utf8'), true, true)
    .importedFiles.map(({ fileName }) => fileName)
    .filter((specifier) => RELATIVE.test(specifier));

/**
 * Each breach of the premise under `root`: a file of the other half that a half imports,
 * directly or through a file outside both, and a relative specifier of a file of a half
 * that names a path outside that half.
 */
function breaches(root: string): readonly string[] {
  const crossings = PURE_CORE_MODULES.flatMap((half) =>
    pureCoreImports(root, half)
      .filter((file) => halfOf(file) !== undefined)
      .map((file) => `${half} imports ${file}`),
  );
  const exits = pureCoreFiles(root).flatMap((file) =>
    relativeSpecifiers(root, file)
      .filter((specifier) => {
        const target = `${path.posix.join(path.posix.dirname(file), specifier)}/`;
        return halfOf(target) !== halfOf(file);
      })
      .map((specifier) => `${file} names ${specifier}, outside its half`),
  );
  return [...crossings, ...exits];
}

describe('the halves of the pure core', { timeout: TREE_TIMEOUT_MS }, () => {
  it('import nothing of each other on this tree, where no relative specifier leaves its half', () => {
    expect(new Set(pureCoreFiles(ROOT).map((file) => halfOf(file)))).toStrictEqual(
      new Set(PURE_CORE_MODULES),
    );
    expect(breaches(ROOT)).toStrictEqual([]);
  });

  it.each([
    {
      how: 'through an alias',
      files: { 'src/lib/stats-engine/score.ts': "import { x } from '@/lib/ai-exchange/extract';" },
      found: ['src/lib/stats-engine/ imports src/lib/ai-exchange/extract.ts'],
    },
    {
      how: 'through a relative specifier',
      files: { 'src/lib/ai-exchange/extract.ts': "export { score } from '../stats-engine/score';" },
      found: [
        'src/lib/ai-exchange/ imports src/lib/stats-engine/score.ts',
        'src/lib/ai-exchange/extract.ts names ../stats-engine/score, outside its half',
      ],
    },
    {
      how: 'through a file outside both halves',
      files: {
        'src/lib/ai-exchange/extract.ts': "import { helper } from '@/lib/shared/helper';",
        'src/lib/shared/helper.ts': "export { score } from '@/lib/stats-engine/score';",
      },
      found: ['src/lib/ai-exchange/ imports src/lib/stats-engine/score.ts'],
    },
  ])('reports a half that imports the other $how', ({ files, found }) => {
    const root = treeWith({
      'src/lib/stats-engine/score.ts': 'export const score = 1;',
      'src/lib/ai-exchange/extract.ts': 'export const x = 1;',
      ...files,
    });

    expect(breaches(root)).toStrictEqual(found);
  });

  it('reports a relative specifier that leaves its half for a fixture, which an alias names instead', () => {
    const root = treeWith({
      'src/lib/stats-engine/score.test.ts':
        "import params from '../../../data/fixtures/stats-engine/params.json';",
      'data/fixtures/stats-engine/params.json': '{}',
    });

    expect(breaches(root)).toStrictEqual([
      'src/lib/stats-engine/score.test.ts names ../../../data/fixtures/stats-engine/params.json, outside its half',
    ]);
  });

  it('accepts the imports of a half of its own files, of fixtures and of packages', () => {
    const root = treeWith({
      'src/lib/stats-engine/score.ts': "export { rate } from './rates/rate';",
      'src/lib/stats-engine/rates/rate.ts': "import { score } from '../score';",
      'src/lib/stats-engine/rates/rate.test.ts': [
        "import { rate } from './rate';",
        "import { score } from '@/lib/stats-engine/score';",
        "import params from '@data/fixtures/stats-engine/params.json';",
        "import { it } from 'vitest';",
      ].join('\n'),
      'src/lib/ai-exchange/extract.ts': "import { z } from 'zod';",
      'data/fixtures/stats-engine/params.json': '{}',
    });

    expect(pureCoreImports(root, 'src/lib/stats-engine/')).toStrictEqual([
      'data/fixtures/stats-engine/params.json',
    ]);
    expect(breaches(root)).toStrictEqual([]);
  });
});

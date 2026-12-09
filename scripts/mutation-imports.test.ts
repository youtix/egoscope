// Proves that the mutation scope reads the fixtures and the setup files from the imports
// of the tree: in throwaway trees, with exact paths, and on this tree, where a walk of
// every node of the syntax tree checks that nothing reaches a file in a way that the
// scanner does not read.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import ts from 'typescript';
import { describe, expect, it, onTestFinished } from 'vitest';
import { z } from 'zod';

import {
  PATH_ALIASES,
  pureCoreFiles,
  pureCoreImports,
  setupImports,
  setupNamesAmong,
} from './mutation-imports';
import { MUTATION_CONFIGURATIONS, PURE_CORE_MODULES } from './mutation-scope';

const ROOT = path.join(import.meta.dirname, '..');
const DATA_ALIAS = '@data/';
// Every file that the scanner tries, in this order, after a specifier that names no file.
const TRIED_SUFFIXES = ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs', '.json'];
// A test on this tree parses every file of the pure core, twice, on a runner that other
// shards and the coverage instrumentation slow down: one took 8 s in CI.
const TREE_TIMEOUT_MS = 30_000;
// The files of code, whose imports the scanner reads.
const CODE = /\.[cm]?[jt]sx?$/u;

/** A throwaway tree that holds `files` (repository-relative path to text), removed when the test ends. */
function treeWith(files: Readonly<Record<string, string>>): string {
  const root = mkdtempSync(path.join(tmpdir(), 'egoscope-mutation-imports-'));
  onTestFinished(() => {
    rmSync(root, { recursive: true, force: true });
  });
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), text);
  }
  return root;
}

// The names under which code may load a file with CommonJS.
const REQUIRE_NAMES: ReadonlySet<string> = new Set(['require', 'createRequire']);
// The functions of Vitest that load a module named by any expression, a built one included.
const VITEST_LOADERS: ReadonlySet<string> = new Set([
  'importActual',
  'importMock',
  'mock',
  'doMock',
]);
// A relative specifier, which the scanner reads: `.`, `..`, `./x` or `../x`.
const RELATIVE_SPECIFIER = /^\.\.?(?:\/|$)/u;
// The specifiers of the modules that Node.js and Bun build in, which name no file.
const BUILT_IN_PREFIX = 'node:';
// The versions of package.json that stand for a local folder instead of a registry's package.
const LOCAL_VERSION = /^(?:file|link|workspace|portal):/u;

const packageJsonSchema = z.object({
  name: z.string(),
  dependencies: z.record(z.string(), z.string()).optional(),
  devDependencies: z.record(z.string(), z.string()).optional(),
  optionalDependencies: z.record(z.string(), z.string()).optional(),
  peerDependencies: z.record(z.string(), z.string()).optional(),
});

/** The packages that the package.json `text` lists from a registry, itself aside. */
function registryPackages(text: string): ReadonlySet<string> {
  const listed = packageJsonSchema.parse(JSON.parse(text));
  const versions = [
    listed.dependencies,
    listed.devDependencies,
    listed.optionalDependencies,
    listed.peerDependencies,
  ].flatMap((group) => Object.entries(group ?? {}));
  return new Set(
    versions
      .filter(([name, version]) => name !== listed.name && !LOCAL_VERSION.test(version))
      .map(([name]) => name),
  );
}

const PACKAGES = registryPackages(readFileSync(path.join(ROOT, 'package.json'), 'utf8'));

/** The package that the bare `specifier` names: `@scope/name` or `name`, without a subpath. */
function packageOf(specifier: string): string {
  const [first = '', second = ''] = specifier.split('/', 2);
  return specifier.startsWith('@') ? `${first}/${second}` : first;
}

/**
 * Says whether the scanner reads `specifier` as it is: a relative path or one of
 * PATH_ALIASES, which it follows, or a `node:` module or a listed package, which name no
 * file of the repository. Any other specifier, such as a `#` import of package.json, the
 * package itself or a path that another alias maps, may load a local file unseen.
 */
const isKnownSpecifier = (specifier: string, packages: ReadonlySet<string>): boolean =>
  RELATIVE_SPECIFIER.test(specifier) ||
  [...PATH_ALIASES].some(([prefix]) => specifier.startsWith(prefix)) ||
  specifier.startsWith(BUILT_IN_PREFIX) ||
  packages.has(packageOf(specifier));

/** What a walk of every node of a file finds. */
type Reads = Readonly<{
  // The specifiers of the static imports and re-exports, which the scanner reads.
  specifiers: readonly string[];
  // Every other import, and every static specifier that the scanner does not know, as
  // `file:line: what`.
  otherImports: readonly string[];
  // Every use of import.meta, and every string outside a specifier that names data/.
  otherReads: readonly string[];
}>;

/** Says whether `node` is the specifier of a static import or re-export. */
function isStaticSpecifier(node: ts.Node): boolean {
  if (!ts.isStringLiteral(node)) {
    return false;
  }
  const { parent } = node;
  return (
    (ts.isImportDeclaration(parent) || ts.isExportDeclaration(parent)) &&
    parent.moduleSpecifier === node
  );
}

/** What `node` is, when it imports a file in a way that the scanner does not read. */
function otherImport(node: ts.Node): string | undefined {
  if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
    return 'a dynamic import()';
  }
  if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
    return 'an import = require()';
  }
  if (ts.isPropertyAccessExpression(node) && VITEST_LOADERS.has(node.name.text)) {
    return `a use of ${node.name.text}`;
  }
  return ts.isIdentifier(node) && REQUIRE_NAMES.has(node.text)
    ? `a use of ${node.text}`
    : undefined;
}

/** What `node` is, when it may read a file otherwise: import.meta, or a string that names data/. */
function otherRead(node: ts.Node): string | undefined {
  if (ts.isMetaProperty(node) && node.keywordToken === ts.SyntaxKind.ImportKeyword) {
    return 'a use of import.meta';
  }
  return (ts.isStringLiteral(node) || ts.isTemplateLiteralToken(node)) &&
    !isStaticSpecifier(node) &&
    node.text.includes('data/')
    ? `a string that names data/: ${JSON.stringify(node.text)}`
    : undefined;
}

/** Walks every node of `text`, the source of `file`, in a package that lists `packages`. */
function readsOf(file: string, text: string, packages: ReadonlySet<string> = PACKAGES): Reads {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const specifiers: string[] = [];
  const otherImports: string[] = [];
  const otherReads: string[] = [];
  const at = (node: ts.Node, what: string): string => {
    const { line } = source.getLineAndCharacterOfPosition(node.getStart(source));
    return `${file}:${String(line + 1)}: ${what}`;
  };
  const visit = (node: ts.Node): void => {
    if (ts.isStringLiteral(node) && isStaticSpecifier(node)) {
      specifiers.push(node.text);
      if (!isKnownSpecifier(node.text, packages)) {
        otherImports.push(at(node, `a specifier that the scanner does not map: "${node.text}"`));
      }
    }
    const imported = otherImport(node);
    if (imported !== undefined) {
      otherImports.push(at(node, imported));
    }
    const read = otherRead(node);
    if (read !== undefined) {
      otherReads.push(at(node, read));
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return { specifiers, otherImports, otherReads };
}

/** What the walk reports for `specifier`, on line `line` of scripts/probe.ts, which the scanner does not map. */
const unmapped = (line: number, specifier: string): string =>
  `scripts/probe.ts:${String(line)}: a specifier that the scanner does not map: "${specifier}"`;

const readsOfFile = (file: string): Reads =>
  readsOf(file, readFileSync(path.join(ROOT, file), 'utf8'));

describe('setupImports', () => {
  it('follows the static imports and re-exports of the configurations, through other local files, packages aside', () => {
    const root = treeWith({
      'stryker.config.ts': [
        "import path from 'node:path';",
        "import type { Stryker } from '@stryker-mutator/core';",
        "import { a } from './scripts/a.ts';",
        "import './scripts/side-effect.ts';",
        "export { b } from './scripts/b';",
        "export * from './scripts/c';",
        'export { path };',
        "// import './scripts/commented.ts';",
        'const quoted = "import \'./scripts/quoted.ts\'";',
      ].join('\n'),
      'vitest.stryker.config.ts': "import config from './vitest.config.ts';\n",
      'vitest.config.ts': "import { d } from './scripts/d.ts';\n",
      'scripts/mutation-run.ts': "import { a } from './a';\n",
      'scripts/a.ts': "import { e } from './nested/e';\n",
      'scripts/nested/e.ts': "import { a } from '../a';\n",
      'scripts/b.ts': '',
      'scripts/c.ts': '',
      'scripts/d.ts': '',
      'scripts/side-effect.ts': '',
      'scripts/commented.ts': '',
      'scripts/quoted.ts': '',
    });

    expect(setupImports(root)).toStrictEqual([
      'scripts/a.ts',
      'scripts/b.ts',
      'scripts/c.ts',
      'scripts/d.ts',
      'scripts/nested/e.ts',
      'scripts/side-effect.ts',
      'vitest.config.ts',
    ]);
  });

  it('resolves an extension-less specifier, the index of a folder, the paths of tsconfig.json and a query', () => {
    const root = treeWith({
      'stryker.config.ts': [
        "import { thing } from '@/lib/thing';",
        "import fixture from '@data/fixtures/f.json';",
        "import text from '@data/fixtures/t.txt?raw';",
        "import { y } from './scripts/y';",
      ].join('\n'),
      'src/lib/thing/index.ts': "import other from '@data/fixtures/g.json';\n",
      'data/fixtures/f.json': '{}',
      'data/fixtures/g.json': '{}',
      // A fixture ends the walk: the imports that its text shows are no code.
      'data/fixtures/t.txt': "import './scripts/never.ts';\n",
      'scripts/never.ts': '',
      'scripts/y.ts': '',
      'scripts/y.json': '{}',
    });

    expect(setupImports(root)).toStrictEqual([
      'data/fixtures/f.json',
      'data/fixtures/g.json',
      'data/fixtures/t.txt',
      'scripts/y.ts',
      'src/lib/thing/index.ts',
    ]);
  });

  it('maps a relative or aliased specifier with `./` and `../` segments to the path that git lists', () => {
    const root = treeWith({
      'vitest.config.ts': [
        "import b from '@data/fixtures/a/../b.json';",
        "import c from '@data/./fixtures/c.json';",
        "import { start } from './scripts/nested/deep/start';",
      ].join('\n'),
      'scripts/nested/deep/start.ts': [
        "import { up } from '../../up';",
        "import { parent } from '..';",
        "import { here } from '.';",
      ].join('\n'),
      'scripts/up.ts': '',
      'scripts/nested/index.ts': '',
      'scripts/nested/deep/index.ts': '',
      'data/fixtures/b.json': '{}',
      'data/fixtures/c.json': '{}',
    });

    expect(setupImports(root)).toStrictEqual([
      'data/fixtures/b.json',
      'data/fixtures/c.json',
      'scripts/nested/deep/index.ts',
      'scripts/nested/deep/start.ts',
      'scripts/nested/index.ts',
      'scripts/up.ts',
    ]);
  });

  it('counts every file that an import of a missing file may name, so that adding or removing it counts', () => {
    const root = treeWith({ 'vitest.config.ts': "import { gone } from './scripts/gone';\n" });
    const tried = ['', ...TRIED_SUFFIXES, ...TRIED_SUFFIXES.map((suffix) => `/index${suffix}`)].map(
      (suffix) => `scripts/gone${suffix}`,
    );

    expect(new Set(setupImports(root))).toStrictEqual(new Set(tried));
    expect(setupImports(root)).toHaveLength(tried.length);
  });

  it('follows the files that a configuration names in a string: setup files, an alias target, Stryker’s tsconfig, plugin and build command, and still finds them once deleted', () => {
    const root = treeWith({
      'vitest.stryker.config.ts': [
        "import path from 'node:path';",
        "import { defineConfig } from 'vitest/config';",
        'export default defineConfig({',
        "  resolve: { alias: { thing: path.join(import.meta.dirname, 'scripts/alias-target.ts') } },",
        '  test: {',
        "    projects: [{ test: { name: 'pure-core', setupFiles: ['./setup.ts'], globalSetup: `scripts/global.ts` } }],",
        '  },',
        '});',
      ].join('\n'),
      'stryker.config.ts': [
        'export default {',
        "  tsconfigFile: 'tsconfig.stryker.json',",
        "  plugins: ['./plugins/local.mjs'],",
        "  buildCommand: 'bun scripts/build.ts --quiet',",
        "  checkers: ['typescript'],",
        "  tempDirName: 'scripts',",
        "  incrementalFile: 'scripts/missing.json',",
        '};',
      ].join('\n'),
      // A named setup file is code: the walk goes on through its imports and its strings,
      // which it reads from its own folder too.
      'setup.ts': "import { helper } from './scripts/helper';\n",
      'scripts/global.ts': "export const runs = readFileSync('runs.json');\n",
      'scripts/runs.json': '{}',
      'scripts/helper.ts': '',
      'scripts/alias-target.ts': '',
      'scripts/build.ts': '',
      'scripts/unnamed.ts': '',
      'plugins/local.mjs': '',
      'tsconfig.stryker.json': '{}',
    });

    expect(setupImports(root)).toStrictEqual([
      'plugins/local.mjs',
      'scripts/alias-target.ts',
      'scripts/build.ts',
      'scripts/global.ts',
      'scripts/helper.ts',
      'scripts/runs.json',
      'setup.ts',
      'tsconfig.stryker.json',
    ]);

    // Deleted while a string still names them, they leave setupImports, and setupNamesAmong
    // finds them among the changed paths, as it does a file that is there.
    const deleted = ['plugins/local.mjs', 'scripts/build.ts', 'scripts/runs.json'];
    for (const file of deleted) {
      rmSync(path.join(root, file));
    }

    const named = [...deleted, 'tsconfig.stryker.json'];

    expect(setupImports(root)).not.toContain('plugins/local.mjs');
    expect(setupNamesAmong(root, ['scripts/unnamed.ts', ...named])).toStrictEqual(named);
  });

  it('reads a string with a space as a whole, and leaves aside a name that leaves the repository or is absolute', () => {
    const tree = treeWith({
      'outside.ts': '',
      'repository/stryker.config.ts': [
        "export const plugins = ['../outside.ts', 'scripts/../../outside.ts', '/scripts/rooted.ts'];",
        "export const tsconfigFile = 'setup files/spaced.json';",
      ].join('\n'),
      'repository/scripts/rooted.ts': '',
      'repository/setup files/spaced.json': '{}',
    });
    const root = path.join(tree, 'repository');

    // From the root, the folder of the configuration, `/scripts/rooted.ts` joins as
    // `scripts/rooted.ts`, the repository-relative path of the file.
    expect(setupImports(root)).toStrictEqual(['scripts/rooted.ts', 'setup files/spaced.json']);
  });

  it('leaves aside a named file that git ignores, so that every checkout counts the same files', () => {
    const root = treeWith({
      '.gitignore': 'reports/\n',
      'stryker.config.ts':
        "export default { incrementalFile: 'reports/incremental.json', tsconfigFile: 'tsconfig.json' };\n",
      'reports/incremental.json': '{}',
      'tsconfig.json': '{}',
    });
    execFileSync('git', ['init', '--quiet'], { cwd: root });

    expect(setupImports(root)).toStrictEqual(['tsconfig.json']);
  });

  it('pins the files that the configurations of the mutation run import or name on this tree', () => {
    expect(setupImports(ROOT)).toStrictEqual([
      '.github/workflows/mutation.yml',
      'bun.lock',
      'package.json',
      'scripts/generated-files.ts',
      'scripts/ignored-folders.ts',
      'scripts/mutation-run.ts',
      'scripts/mutation-scope.ts',
      'scripts/route-shells.ts',
      'scripts/signal-relay.ts',
      'scripts/vitest-shard.ts',
      'scripts/vitest-skip-guard.ts',
      'stryker.config.ts',
      'tsconfig.json',
      'vitest.config.ts',
      'vitest.database-guard.ts',
      'vitest.dom-setup.ts',
      'vitest.network-guard.ts',
      'vitest.pinned-clock.ts',
      'vitest.stryker.config.ts',
    ]);
  });

  it('finds no other import in the configurations or the files of code that they import or name, which the closure would not reach', () => {
    const files = [...MUTATION_CONFIGURATIONS, ...setupImports(ROOT)].filter((file) =>
      CODE.test(file),
    );

    expect(files.flatMap((file) => readsOfFile(file).otherImports)).toStrictEqual([]);
  });
});

describe('pureCoreImports', { timeout: TREE_TIMEOUT_MS }, () => {
  it('finds the files outside a half of the pure core that its .ts files import, its own files aside', () => {
    const root = treeWith({
      'src/lib/ai-exchange/extract.test.ts': [
        "import comment from '@data/fixtures/ai-exchange/comment.json';",
        "import { extract } from './extract';",
        "import { z } from 'zod';",
      ].join('\n'),
      'src/lib/ai-exchange/extract.ts': '',
      'src/lib/stats-engine/profiles/evaluate.test.ts':
        "export { default } from '@data/fixtures/stats-engine/params.json';\n",
      'src/lib/stats-engine/notes.md': "import notes from '@data/fixtures/notes.json';\n",
      'data/fixtures/ai-exchange/comment.json': '{}',
      'data/fixtures/stats-engine/params.json': '{}',
      'data/fixtures/telegram/answers.json': '{}',
      'data/fixtures/notes.json': '{}',
    });

    expect(pureCoreImports(root, 'src/lib/ai-exchange/')).toStrictEqual([
      'data/fixtures/ai-exchange/comment.json',
    ]);
    expect(pureCoreImports(root, 'src/lib/stats-engine/')).toStrictEqual([
      'data/fixtures/stats-engine/params.json',
    ]);
  });

  it('finds no file outside the pure core in a tree without one', () => {
    const root = treeWith({ 'data/fixtures/f.json': '{}' });

    expect(PURE_CORE_MODULES.map((half) => pureCoreImports(root, half))).toStrictEqual([[], []]);
  });

  it.each([
    ['src/lib/stats-engine/', 'data/fixtures/stats-engine/engine-params.json'],
    ['src/lib/ai-exchange/', 'data/fixtures/ai-exchange/extract-json/comment.json'],
  ])(
    'returns on this tree exactly the fixtures that the `@data/` specifiers of %s name',
    (half, fixture) => {
      const named = new Set(
        pureCoreFiles(ROOT)
          .filter((file) => file.startsWith(half))
          .flatMap((file) =>
            readsOfFile(file)
              .specifiers.filter((specifier) => specifier.startsWith(DATA_ALIAS))
              .map((specifier) => `data/${specifier.slice(DATA_ALIAS.length)}`),
          ),
      );
      const imported = pureCoreImports(ROOT, half);

      expect(named).toContain(fixture);
      expect(new Set(imported)).toStrictEqual(named);
      expect(imported).toHaveLength(named.size);
    },
  );

  it('finds on this tree no other way for the pure core to read a file, which the count would miss', () => {
    const reads = pureCoreFiles(ROOT).flatMap((file) => {
      const found = readsOfFile(file);
      return [...found.otherImports, ...found.otherReads];
    });

    expect(pureCoreFiles(ROOT)).toContain('src/lib/ai-exchange/extract-json.test.ts');
    expect(reads).toStrictEqual([]);
  });

  it('maps the specifiers as tsconfig.json maps its paths, which it maps no other way', () => {
    const read = ts.readConfigFile(path.join(ROOT, 'tsconfig.json'), (file) =>
      ts.sys.readFile(file),
    );
    // The options as Bun reads them, those of a configuration that it extends included.
    const { options } = ts.parseJsonConfigFileContent(read.config, ts.sys, ROOT);
    const paths = Object.fromEntries(
      [...PATH_ALIASES].map(([prefix, folder]) => [`${prefix}*`, [`./${folder}*`]]),
    );

    expect(options.paths).toStrictEqual(paths);
    // A base folder would let a bare specifier name a local file.
    expect(Object.keys(options)).not.toContain('baseUrl');
    expect(paths).toStrictEqual({ '@/*': ['./src/*'], '@data/*': ['./data/*'] });
  });
});

describe('the walk that guards the scope', () => {
  it('reports each other way to import or read a file, with its file and line', () => {
    const text = [
      "import fixture from '@data/fixtures/f.json';",
      "const later = await import('@data/fixtures/g.json');",
      "const loaded = require('./h.json');",
      "import other = require('./i');",
      'const here = import.meta.dirname;',
      "const named = 'data/fixtures/j.json';",
      'const built = `../data/${here}`;',
      '// data/fixtures/k.json, in a comment, reads nothing.',
      "const actual = await vi.importActual('@data' + '/fixtures/l.json');",
      "vi.mock('./m');",
      "vi.doMock('./n');",
      "const mocked = await vi.importMock('./o');",
    ].join('\n');

    expect(readsOf('src/lib/stats-engine/probe.test.ts', text)).toStrictEqual({
      specifiers: ['@data/fixtures/f.json'],
      otherImports: [
        'src/lib/stats-engine/probe.test.ts:2: a dynamic import()',
        'src/lib/stats-engine/probe.test.ts:3: a use of require',
        'src/lib/stats-engine/probe.test.ts:4: an import = require()',
        'src/lib/stats-engine/probe.test.ts:9: a use of importActual',
        'src/lib/stats-engine/probe.test.ts:10: a use of mock',
        'src/lib/stats-engine/probe.test.ts:11: a use of doMock',
        'src/lib/stats-engine/probe.test.ts:12: a use of importMock',
      ],
      otherReads: [
        'src/lib/stats-engine/probe.test.ts:2: a string that names data/: "@data/fixtures/g.json"',
        'src/lib/stats-engine/probe.test.ts:5: a use of import.meta',
        'src/lib/stats-engine/probe.test.ts:6: a string that names data/: "data/fixtures/j.json"',
        'src/lib/stats-engine/probe.test.ts:7: a string that names data/: "../data/"',
      ],
    });
  });

  it('reports each static specifier that is neither relative, an alias of the scanner, a `node:` module nor a package listed from a registry', () => {
    const packages = registryPackages(
      JSON.stringify({
        name: 'example-app',
        dependencies: { zod: '4.0.0', '@scope/kit': '1.0.0', local: 'file:./scripts/local' },
        devDependencies: { linked: 'link:../linked', member: 'workspace:*', ported: 'portal:./p' },
        optionalDependencies: { optional: '1.0.0' },
        peerDependencies: { peer: '1.0.0' },
      }),
    );
    const text = [
      "import a from '.';",
      "import b from '..';",
      "import c from './c';",
      "import d from '../d';",
      "import e from '@/lib/e';",
      "import f from '@data/fixtures/f.json';",
      "import path from 'node:path';",
      "import { z } from 'zod';",
      "import { kit } from '@scope/kit/sub/path';",
      "import { optional } from 'optional';",
      "export { peer } from 'peer';",
      "import probe from '#probe/helper.ts';",
      "import scripts from '@scripts/helper';",
      "import based from 'scripts/helper';",
      "import self from 'example-app/helper';",
      "import local from 'local';",
      "import linked from 'linked';",
      "import member from 'member/x';",
      "import ported from 'ported';",
      "import other from '@scope/other';",
      "import bare from 'path';",
      "import dotted from '.hidden/x';",
    ].join('\n');

    expect(readsOf('scripts/probe.ts', text, packages).otherImports).toStrictEqual([
      unmapped(12, '#probe/helper.ts'),
      unmapped(13, '@scripts/helper'),
      unmapped(14, 'scripts/helper'),
      unmapped(15, 'example-app/helper'),
      unmapped(16, 'local'),
      unmapped(17, 'linked'),
      unmapped(18, 'member/x'),
      unmapped(19, 'ported'),
      unmapped(20, '@scope/other'),
      unmapped(21, 'path'),
      unmapped(22, '.hidden/x'),
    ]);
  });
});

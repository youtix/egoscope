/**
 * The files outside the pure core whose change can change what mutation testing finds,
 * read from the imports of the head being tested, the working tree that the mutation
 * gate runs in (mutation-gate.ts), never from a hand-written list:
 *
 * - pureCoreImports: the files outside a half of the pure core, one of its modules, that a
 *   file of that half, a test included, imports, which are the fixtures of data/ that its
 *   tests import as `@data/...`;
 * - setupImports: the files that the configurations of the mutation run
 *   (MUTATION_CONFIGURATIONS) import or name, directly or through another local file;
 * - setupNamesAmong: the changed paths that a string of the setup names, a file there or not;
 * - scopeImports: all of these, as the mutation scope reads them (mutation-scope.ts).
 *
 * Files are parsed with the TypeScript compiler, so a comment that names a file imports
 * nothing. Only static imports and re-exports are read (`import x from`, `import '…'`,
 * `export … from`), of a relative path or of a path that tsconfig.json maps; packages are
 * left aside. A test of mutation-imports.test.ts refuses every other way to read a file in
 * the pure core and every other import in the configurations, which would escape this
 * count: a dynamic import, a `require`, a loader of Vitest, and a specifier that is
 * neither relative, one of PATH_ALIASES, a `node:` module nor a package that package.json
 * lists from a registry, such as a `#` import of package.json or a path that another alias
 * of tsconfig.json or of Vite would map.
 *
 * A configuration also loads files that it names in an option rather than imports:
 * Vitest's `setupFiles` and `globalSetup`, the target of a `resolve.alias`, Stryker's
 * `tsconfigFile`, a local plugin or the script of its `buildCommand`. So the setup also
 * counts every file that a string of a configuration, or of a file of code that the setup
 * holds, names as a whole or by one of its words, read from the repository's root or from
 * the folder of that file. This over-counts, which is safe: a string that names a file
 * the run never loads only makes the run start once more. A file that git ignores is left
 * aside, a package for example, which package.json and bun.lock stand for, so that the
 * setup is the same in every checkout. A path built from several strings is not seen: a
 * configuration names a file in one string.
 *
 * The walk reads the imports of every file of code that it reaches, and a fixture ends
 * it: data/ holds no code (CLAUDE.md, and the structure check refuses code there), so a
 * fixture imports nothing and there is no closure to compute through it.
 *
 * The head's imports are enough. A fixture that the base imported and the head no longer
 * does stops being imported only through a change of a file of the pure core, which is in
 * the scope itself; and a fixture that the head imports but that is missing still counts,
 * since its specifier names it. A file that the setup names stops or starts being named
 * only through a change of a string in a file of the setup; but setupImports keeps only
 * the named files that are there, so a named file that the head deletes or renames, while
 * a string still names it, counts through setupNamesAmong, which matches the changed
 * paths against every name that a string of the setup gives, a file there or not.
 */
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

import ts from 'typescript';

import { MUTATION_CONFIGURATIONS, PURE_CORE_MODULES } from './mutation-scope';

import type { ScopeImports } from './mutation-scope';

/** The prefixes that tsconfig.json maps (`paths`), and the folders that they stand for. */
export const PATH_ALIASES: ReadonlyMap<string, string> = new Map([
  ['@/', 'src/'],
  ['@data/', 'data/'],
]);

// A relative specifier: `.`, `..`, `./x` or `../x`.
const RELATIVE = /^\.\.?(?:\/|$)/u;
// What starts a query that Vite reads, such as `?raw`, which names no other file.
const QUERY = '?';
// The extensions that Vite and Bun try after a specifier that names no file as it is.
// Their orders differ, and this one only says which file counts when resolution finds
// one: no two of them sit side by side for one specifier in this repository, which
// ambiguousImports checks.
const EXTENSIONS: readonly string[] = [
  '.ts',
  '.tsx',
  '.mts',
  '.cts',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.json',
];
// The files whose imports are read: code. A fixture is data, which imports nothing.
const CODE = /\.[cm]?[jt]sx?$/u;
// The extension of the files of the pure core that Stryker and Vitest read.
const PURE_CORE_EXTENSION = '.ts';
// What separates the words of a string, such as the command of Stryker's `buildCommand`.
const WHITESPACE = /\s+/u;
// How a repository-relative path that leaves the repository starts.
const OUTSIDE = '../';
// The status of `git check-ignore --quiet` when git ignores the path.
const GIT_IGNORED = 0;

const byPath = (left: string, right: string): number => left.localeCompare(right, 'en');

const isFile = (root: string, file: string): boolean =>
  statSync(path.join(root, file), { throwIfNoEntry: false })?.isFile() === true;

const isFolder = (root: string, folder: string): boolean =>
  statSync(path.join(root, folder), { throwIfNoEntry: false })?.isDirectory() === true;

/** `specifier` without the query that it may end with. */
function withoutQuery(specifier: string): string {
  const query = specifier.indexOf(QUERY);
  return query === -1 ? specifier : specifier.slice(0, query);
}

/** The specifiers of the static imports and re-exports of `source`. */
function moduleSpecifiers(source: ts.SourceFile): readonly string[] {
  return source.statements.flatMap((statement) => {
    if (!ts.isImportDeclaration(statement) && !ts.isExportDeclaration(statement)) {
      return [];
    }
    const specifier = statement.moduleSpecifier;
    return specifier !== undefined && ts.isStringLiteral(specifier) ? [specifier.text] : [];
  });
}

/** The repository path that `specifier`, imported by `from`, names, or undefined for a package. */
function localTarget(from: string, specifier: string): string | undefined {
  if (RELATIVE.test(specifier)) {
    return path.posix.join(path.posix.dirname(from), specifier);
  }
  const alias = [...PATH_ALIASES].find(([prefix]) => specifier.startsWith(prefix));
  if (alias === undefined) {
    return undefined;
  }
  const [prefix, folder] = alias;
  return path.posix.normalize(`${folder}${specifier.slice(prefix.length)}`);
}

/**
 * The files that resolution tries, in its order, for `specifier` imported by `from`: none
 * for a package.
 */
function candidatesOf(from: string, specifier: string): readonly string[] {
  const target = localTarget(from, withoutQuery(specifier));
  return target === undefined
    ? []
    : [
        target,
        ...EXTENSIONS.map((extension) => `${target}${extension}`),
        ...EXTENSIONS.map((extension) => `${target}/index${extension}`),
      ];
}

/**
 * The files that `specifier`, imported by `from`, loads: none for a package, the first
 * file that resolution finds, or, when it finds none, every file that it tries, so that
 * the file counts whichever of them the head adds or removes.
 */
function resolveImport(root: string, from: string, specifier: string): readonly string[] {
  const tried = candidatesOf(from, specifier);
  const found = tried.find((file) => isFile(root, file));
  return found === undefined ? tried : [found];
}

/** The text of every string of `source` that holds no substitution. */
function stringsOf(source: ts.SourceFile): readonly string[] {
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      found.push(node.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

/** Says whether git ignores `file` under `root`; outside a repository, or without git, it does not. */
const isIgnoredByGit = (root: string, file: string): boolean =>
  spawnSync('git', ['check-ignore', '--quiet', '--', file], { cwd: root, stdio: 'ignore' })
    .status === GIT_IGNORED;

/**
 * The repository paths that `text`, a string of `from`, may name as a whole or by one of
 * its words, read from the root or from the folder of `from`, whether a file is there or not.
 */
function namesOf(from: string, text: string): readonly string[] {
  return [text, ...text.split(WHITESPACE)]
    .flatMap((word) => [
      path.posix.normalize(word),
      path.posix.join(path.posix.dirname(from), word),
    ])
    .filter((file) => !file.startsWith(OUTSIDE) && !path.posix.isAbsolute(file));
}

/** The files that git does not ignore which `text`, a string of `from`, names (namesOf). */
function namedFiles(root: string, from: string, text: string): readonly string[] {
  return namesOf(from, text).filter((file) => isFile(root, file) && !isIgnoredByGit(root, file));
}

/** The parsed source of `file` under `root`, if it is code that exists. */
function codeAt(root: string, file: string): ts.SourceFile | undefined {
  if (!CODE.test(file) || !isFile(root, file)) {
    return undefined;
  }
  const text = readFileSync(path.join(root, file), 'utf8');
  return ts.createSourceFile(file, text, ts.ScriptTarget.Latest);
}

/** The local files that `file` imports, if it is code that exists. */
function importsOf(root: string, file: string): readonly string[] {
  const source = codeAt(root, file);
  return source === undefined
    ? []
    : moduleSpecifiers(source).flatMap((specifier) => resolveImport(root, file, specifier));
}

/** The local files that `file` imports or names in a string, if it is code that exists. */
function importsAndNamesOf(root: string, file: string): readonly string[] {
  const source = codeAt(root, file);
  return source === undefined
    ? []
    : [
        ...moduleSpecifiers(source).flatMap((specifier) => resolveImport(root, file, specifier)),
        ...stringsOf(source).flatMap((text) => namedFiles(root, file, text)),
      ];
}

/**
 * The local files that `entries` reach, directly or through other local files, sorted:
 * `follow` says which files one file reaches.
 */
function closure(
  root: string,
  entries: readonly string[],
  follow: (root: string, file: string) => readonly string[],
): readonly string[] {
  const reached = new Set<string>();
  const visit = (file: string): void => {
    for (const imported of follow(root, file)) {
      if (reached.has(imported)) {
        continue;
      }
      reached.add(imported);
      visit(imported);
    }
  };
  for (const entry of entries) {
    visit(entry);
  }
  return [...reached].toSorted(byPath);
}

/** Every file of the pure core under `root`, tests included, repository-relative. */
export function pureCoreFiles(root: string): readonly string[] {
  return PURE_CORE_MODULES.flatMap((folder) =>
    isFolder(root, folder)
      ? readdirSync(path.join(root, folder), { recursive: true, encoding: 'utf8' })
          .map((file) => `${folder}${file.split(path.sep).join('/')}`)
          .filter((file) => file.endsWith(PURE_CORE_EXTENSION))
      : [],
  );
}

/**
 * The files outside `half`, a folder of PURE_CORE_MODULES, that a file of `half` under
 * `root` imports, directly or not: the fixtures of data/ that its tests read,
 * repository-relative. A file of the other half that it imports counts too, which the
 * premise of the halves refuses (mutation-scope.test.ts).
 */
export function pureCoreImports(root: string, half: string): readonly string[] {
  const files = pureCoreFiles(root).filter((file) => file.startsWith(half));
  return closure(root, files, importsOf).filter((file) => !file.startsWith(half));
}

/**
 * The files under `root` that the configurations of the mutation run import or name in
 * a string, directly or through another local file of code, repository-relative.
 */
export function setupImports(root: string): readonly string[] {
  return closure(root, MUTATION_CONFIGURATIONS, importsAndNamesOf);
}

/**
 * The paths among `paths` (repository-relative) that a string of the configurations of
 * the mutation run, or of a file of code that the setup holds, names as setupImports reads
 * it, whether the file is there or not: a file that a change deletes or renames while a
 * configuration still names it is gone from the head and from setupImports, and the run
 * that follows cannot load it.
 */
export function setupNamesAmong(root: string, paths: readonly string[]): readonly string[] {
  const files = new Set([...MUTATION_CONFIGURATIONS, ...setupImports(root)]);
  const named = new Set(
    [...files].flatMap((file) => {
      const source = codeAt(root, file);
      return source === undefined ? [] : stringsOf(source).flatMap((text) => namesOf(file, text));
    }),
  );
  return paths.filter((file) => named.has(file));
}

/**
 * What the files under `root` reach, for the mutation scope (mutation-scope.ts): the files
 * that the setup imports or names, with the paths among `changed` that a string of the
 * setup names, a file there or not (setupNamesAmong), and for each half of the pure core,
 * the files outside it that it imports (pureCoreImports).
 */
export function scopeImports(root: string, changed: readonly string[]): ScopeImports {
  return {
    setup: new Set([...setupImports(root), ...setupNamesAmong(root, changed)]),
    halves: new Map(PURE_CORE_MODULES.map((half) => [half, new Set(pureCoreImports(root, half))])),
  };
}

/** The files of code under `root` that the configurations of the mutation run reach, sorted. */
function setupCode(root: string): readonly string[] {
  const files = new Set([...MUTATION_CONFIGURATIONS, ...setupImports(root)]);
  return [...files].filter((file) => CODE.test(file)).toSorted(byPath);
}

/**
 * Each static import, of a file of code that the scan reads (the configurations of the
 * mutation run, the files of setupImports and those of the pure core), for which more than
 * one of the files that resolution tries exists, as `<file>: '<specifier>' resolves to
 * <candidate>, <candidate>`. The scan counts the first that it finds, so it relies on there
 * being none.
 */
export function ambiguousImports(root: string): readonly string[] {
  const files = new Set([...setupCode(root), ...pureCoreFiles(root)]);
  return [...files].flatMap((file) => {
    const source = codeAt(root, file);
    const specifiers = source === undefined ? [] : moduleSpecifiers(source);
    return specifiers
      .map((specifier) => ({
        specifier,
        found: candidatesOf(file, specifier).filter((candidate) => isFile(root, candidate)),
      }))
      .filter(({ found }) => found.length > 1)
      .map(({ specifier, found }) => `${file}: '${specifier}' resolves to ${found.join(', ')}`);
  });
}

// The functions of node:path that build one path from several strings.
const PATH_BUILDERS: ReadonlySet<string> = new Set(['join', 'resolve']);

/** Says whether `node` is a call of `path.join` or `path.resolve` with more than one argument. */
function isBuiltPath(node: ts.Node): boolean {
  return (
    ts.isCallExpression(node) &&
    ts.isPropertyAccessExpression(node.expression) &&
    ts.isIdentifier(node.expression.expression) &&
    node.expression.expression.text === 'path' &&
    PATH_BUILDERS.has(node.expression.name.text) &&
    node.arguments.length > 1
  );
}

/**
 * Each string of the files of code of the setup (the configurations of the mutation run
 * and the files of setupImports) that is built from several parts, a template literal with
 * a substitution or a call of `path.join` or `path.resolve` with more than one argument, as
 * `<file>: <source text>`, by file, then in their order in the file. The scan reads the
 * strings of the setup one by one, so it relies on none of these naming a file that the run
 * loads. Its limits: it sees `join` and `resolve` only on an identifier named `path`, and
 * no concatenation such as `'a' + 'b'`; the setup holds neither other form.
 */
export function builtStrings(root: string): readonly string[] {
  return setupCode(root).flatMap((file) => {
    const source = codeAt(root, file);
    const found: string[] = [];
    const visit = (node: ts.Node): void => {
      if (ts.isTemplateExpression(node) || isBuiltPath(node)) {
        found.push(`${file}: ${node.getText(source)}`);
      }
      ts.forEachChild(node, visit);
    };
    if (source !== undefined) {
      visit(source);
    }
    return found;
  });
}

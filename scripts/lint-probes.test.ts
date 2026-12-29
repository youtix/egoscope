// Pins what the narrower program of the probe project rests on (lint-probes.ts): its
// tsconfig.json roots it in the files that the probe project writes, with the project's own
// settings, and it holds every declaration that reaches past its own file in the program of
// the whole copy of src/, those of the packages that src/ imports included. So a probe sees
// the same global types as a real file at its path.
import { appendFileSync, existsSync, lstatSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import ts from 'typescript';
import { afterAll, describe, expect, it, onTestFinished } from 'vitest';
import { z } from 'zod';

import { createProbes, PROBE_TIMEOUT_MS } from './lint-probes';

const ROOT = path.join(import.meta.dirname, '..');
// A file of the copied src/ that a caller lints itself, as eslint-format-rule.test.ts does. It
// imports nothing and no probe file imports it: only a program that has it as a root holds it.
const OWN_FILE = 'src/lib/wording/numbers.ts';
// A probe file that eslint-module-order.test.ts also passes as an own file.
const PROBE_AND_OWN_FILE = 'src/app/probe/helper.ts';
// A global that a file of src/ may declare, as an augmentation of Intl would.
const GLOBAL_DECLARATION = '\ndeclare global {\n  const probeGlobal: string;\n}\n';
// What the probe project holds beside the copy of src/ and the probe files.
const SETTINGS = new Set(['package.json', 'tsconfig.json', 'tsconfig.project.json']);
// The one root of the probe project's program that the program of the whole copy lacks.
const GLOBALS_ROOT = '.probe/globals.ts';
// The declarations of Next.js that type process.env.NODE_ENV, which no probe file imports.
const NEXT_GLOBALS = 'node_modules/next/types/global.d.ts';

// The real files of src/ that a probe file takes the place of, with the placeholder `export {};`.
const REPLACED_FILES = [
  'src/lib/env/index.ts',
  'src/lib/link-check/http.test.ts',
  'src/lib/link-check/http.ts',
  'src/lib/log/console-sink.ts',
  'src/lib/outbound-addresses/address-rules.test.ts',
  'src/lib/outbound-addresses/address-rules.ts',
];
// What the guards say of a file when a declaration that reaches past its file escapes the probe program.
const UNSEEN =
  'the lint probes would not see its declarations: include it in the program of the probe project (lint-probes.ts).';
const REPLACED_UNSEEN =
  'a probe file takes its place, so the lint probes would not see its declarations: move them to a file of their own.';

// The compiler options that hold an absolute path, which differs from one folder to the other.
const PATH_OPTIONS = new Set(['configFilePath', 'pathsBasePath', 'tsBuildInfoFile']);

// The setup of nine of the eleven files that use the harness: no own files. Own files only add
// roots, so this program is the one that may lack a global of the whole copy.
const { project, lint, remove } = createProbes();
// The setup of eslint-format-rule.test.ts, whose own file joins the roots.
const withOwnFile = createProbes([OWN_FILE]);

/** The parsed tsconfig.json at `file`, extends followed, as the TypeScript project service reads it. */
function parse(file: string): ts.ParsedCommandLine | undefined {
  return ts.getParsedCommandLineOfConfigFile(
    file,
    {},
    {
      ...ts.sys,
      onUnRecoverableConfigFileDiagnostic: () => undefined,
    },
  );
}

/** The roots of the program of `config`, relative to the probe project `folder`. */
function rootsOf(config: ts.ParsedCommandLine | undefined, folder = project): readonly string[] {
  return config?.fileNames.map((file) => path.relative(folder, file)) ?? [];
}

/** `options` without those that hold an absolute path. */
function withoutPaths(options: ts.CompilerOptions = {}): ts.CompilerOptions {
  return Object.fromEntries(Object.entries(options).filter(([key]) => !PATH_OPTIONS.has(key)));
}

/**
 * The paths, relative to `folder` and with forward slashes, of the files below it. A symbolic
 * link is neither listed nor entered: what it points to may change while the folder is read.
 */
function filesBelow(folder: string): readonly string[] {
  const entries = readdirSync(folder, { withFileTypes: true });
  const own = entries.filter((entry) => entry.isFile()).map((entry) => entry.name);
  const deeper = entries
    .filter((entry) => entry.isDirectory())
    .flatMap(({ name }) => filesBelow(path.join(folder, name)).map((file) => `${name}/${file}`));
  return [...own, ...deeper];
}

/**
 * Whether the probe project `folder` wrote `file`: the project has no file at that path, or
 * another one, as a probe file that takes the place of a file of src/ is.
 */
function wasWritten(folder: string, file: string): boolean {
  const own = path.join(ROOT, file);
  return (
    !existsSync(own) || readFileSync(own, 'utf8') !== readFileSync(path.join(folder, file), 'utf8')
  );
}

/** How a module declaration is written when it reaches past its file: undefined for a namespace. */
function ambientName(statement: ts.ModuleDeclaration): string | undefined {
  if ((statement.flags & ts.NodeFlags.GlobalAugmentation) !== 0) {
    return 'declare global';
  }
  return ts.isStringLiteral(statement.name) ? `declare module '${statement.name.text}'` : undefined;
}

/**
 * How `source` reaches past its own file: as a script, whose declarations are global, and by
 * each `declare global` and `declare module '…'`. Empty for a module that keeps to itself.
 */
function reachPastFile(source: ts.SourceFile): readonly string[] {
  const script = ts.isExternalModule(source) ? [] : ['a script'];
  const declarations = source.statements
    .filter((statement) => ts.isModuleDeclaration(statement))
    .map((statement) => ambientName(statement))
    .filter((name) => name !== undefined);
  return [...script, ...declarations];
}

/** The reach of `text`, parsed as the file `file`. */
function reachOfText(file: string, text: string): readonly string[] {
  const kind = file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  return reachPastFile(ts.createSourceFile(file, text, ts.ScriptTarget.Latest, false, kind));
}

/**
 * A file of a program, relative to the probe project `folder`, or from `node_modules/` for a
 * package's.
 */
function shortName(folder: string, file: string): string {
  const packages = file.indexOf('/node_modules/');
  return packages === -1 ? path.relative(folder, file) : file.slice(packages + 1);
}

/**
 * The files of the program of `config` that reach past their own file, the declaration files
 * of the default libraries and of the packages included.
 */
function filesReachingPast(
  config: ts.ParsedCommandLine | undefined,
  folder = project,
): ReadonlySet<string> {
  const program = ts.createProgram({
    rootNames: config?.fileNames ?? [],
    options: config?.options ?? {},
  });
  return new Set(
    program
      .getSourceFiles()
      .filter((source) => reachPastFile(source).length > 0)
      .map((source) => shortName(folder, source.fileName)),
  );
}

/**
 * The files that reach past their own file in the program of the whole copy of src/ of the
 * probe project `folder`, and that its probe program lacks.
 */
function missingFromProbes(folder: string): readonly string[] {
  const whole = [...filesReachingPast(parse(path.join(folder, 'tsconfig.project.json')), folder)];
  const probe = filesReachingPast(parse(path.join(folder, 'tsconfig.json')), folder);
  return whole.filter((file) => !probe.has(file));
}

describe('the program of the probe project', { timeout: PROBE_TIMEOUT_MS }, () => {
  afterAll(() => {
    remove();
    withOwnFile.remove();
  });
  const config = parse(path.join(project, 'tsconfig.json'));
  const whole = parse(path.join(project, 'tsconfig.project.json'));

  it.each([
    ['no own file', project, []],
    ['an own file', withOwnFile.project, [OWN_FILE]],
  ])(
    "roots the program in the files that the probe project writes and the caller's own files, nothing else, with %s",
    (_setup, folder, ownFiles) => {
      const written = filesBelow(folder).filter(
        (file) => !SETTINGS.has(file) && wasWritten(folder, file),
      );
      const roots = rootsOf(parse(path.join(folder, 'tsconfig.json')), folder);

      expect(written).toContain(GLOBALS_ROOT);
      expect(roots).toHaveLength(written.length + ownFiles.length);
      expect(new Set(roots)).toStrictEqual(new Set([...written, ...ownFiles]));
    },
  );

  it('lists the files of the probe project without entering its link to node_modules', () => {
    expect(lstatSync(path.join(project, 'node_modules')).isSymbolicLink()).toBe(true);
    expect(filesBelow(project).find((file) => file.startsWith('node_modules/'))).toBeUndefined();
  });

  it('lists an own file that is also a probe file once', () => {
    const both = createProbes([PROBE_AND_OWN_FILE]);
    onTestFinished(both.remove);

    const tsconfig: unknown = JSON.parse(
      readFileSync(path.join(both.project, 'tsconfig.json'), 'utf8'),
    );
    const { include } = z.object({ include: z.array(z.string()) }).parse(tsconfig);

    expect(include.filter((file) => file === PROBE_AND_OWN_FILE)).toStrictEqual([
      PROBE_AND_OWN_FILE,
    ]);
    expect(include).toHaveLength(new Set(include).size);
  });

  it("keeps the project's compiler options, through extends", () => {
    const own = parse(path.join(ROOT, 'tsconfig.json'));

    expect(config?.options.paths).toStrictEqual({ '@/*': ['./src/*'], '@data/*': ['./data/*'] });
    expect(withoutPaths(config?.options)).toStrictEqual(withoutPaths(own?.options));
  });

  it('holds every declaration that reaches past its file in the program of the whole copy of src/', () => {
    const extra = rootsOf(config).filter((root) => !rootsOf(whole).includes(root));
    const wholeFiles = filesReachingPast(whole);
    const probeFiles = filesReachingPast(config);

    // The comparison means something only if the whole program leaves out the probe project's
    // own root of the packages' declarations, and holds them through the files of src/.
    expect(extra).toStrictEqual([GLOBALS_ROOT]);
    expect(wholeFiles).toContain(NEXT_GLOBALS);
    expect(missingFromProbes(project).map((file) => `${file}: ${UNSEEN}`)).toStrictEqual([]);
    expect(probeFiles).toStrictEqual(wholeFiles);
  });

  it('finds no declaration that reaches past its file in the files of src/ that a probe file replaces', () => {
    // Neither program of the comparison above holds these files as src/ writes them.
    const replaced = filesBelow(project).filter(
      (file) =>
        file.startsWith('src/') && existsSync(path.join(ROOT, file)) && wasWritten(project, file),
    );
    const reaching = replaced.filter(
      (file) => reachOfText(file, readFileSync(path.join(ROOT, file), 'utf8')).length > 0,
    );

    expect(new Set(replaced)).toStrictEqual(new Set(REPLACED_FILES));
    expect(reaching.map((file) => `${file}: ${REPLACED_UNSEEN}`)).toStrictEqual([]);
  });

  it('names a file of src/ that declares a global outside the probe program of most callers', () => {
    const broken = createProbes();
    onTestFinished(broken.remove);
    appendFileSync(path.join(broken.project, OWN_FILE), GLOBAL_DECLARATION);

    const text = readFileSync(path.join(broken.project, OWN_FILE), 'utf8');

    expect(reachOfText(OWN_FILE, text)).toStrictEqual(['declare global']);
    expect(missingFromProbes(broken.project)).toStrictEqual([OWN_FILE]);
  });

  it('gives a probe the globals of the packages that src/ imports, as a real file sees them', async () => {
    // next/types/global.d.ts types NODE_ENV as a union of three strings: never undefined.
    const messages = await lint(
      'src/lib/env/probe.ts',
      "export const mode = process.env.NODE_ENV ?? 'test';\n",
    );

    expect(messages.map(({ ruleId, line, column }) => ({ ruleId, line, column }))).toStrictEqual([
      { ruleId: '@typescript-eslint/no-unnecessary-condition', line: 1, column: 21 },
    ]);
  });

  describe('the lint of a probe', () => {
    it('refuses a path that is neither a probe file nor an own file of the caller', async () => {
      await expect(lint(OWN_FILE, 'export {};\n')).rejects.toThrow(
        new Error(
          `Add ${OWN_FILE} to PROBE_FILES or to the own files of createProbes, so that it exists before the first lint.`,
        ),
      );
    });

    it('lints the same path once the caller names it among its own files', async () => {
      await expect(withOwnFile.lint(OWN_FILE, 'export {};\n')).resolves.toStrictEqual([]);
    });

    it('refuses a probe that does not parse, with the message of the parser', async () => {
      await expect(lint('scripts/probe.ts', 'const = 1;\n')).rejects.toThrow(
        new Error(
          'Probe scripts/probe.ts does not parse: Parsing error: Variable declaration expected.',
        ),
      );
    });
  });
});

describe('the reach of a file past itself', () => {
  it.each([
    ['a script file', 'const answer = 42;\n', ['a script']],
    [
      'declare global',
      'export {};\ndeclare global {\n  const answer: number;\n}\n',
      ['declare global'],
    ],
    [
      'declare module',
      "export {};\ndeclare module 'probe' {\n  const answer: number;\n}\n",
      ["declare module 'probe'"],
    ],
    [
      'a script that declares a module',
      "declare module '*.css' {\n  const classes: string;\n}\n",
      ['a script', "declare module '*.css'"],
    ],
  ])('names %s', (_kind, text, reach) => {
    expect(reachOfText('src/lib/probe/probe.ts', text)).toStrictEqual(reach);
  });

  it.each([
    ['a module', "import { now } from '@/lib/time';\n\nexport const at = now;\n"],
    ['a local namespace', 'export {};\ndeclare namespace Probe {\n  const answer: number;\n}\n'],
  ])('lets %s pass', (_kind, text) => {
    expect(reachOfText('src/lib/probe/probe.tsx', text)).toStrictEqual([]);
  });
});

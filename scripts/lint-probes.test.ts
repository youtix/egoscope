// Pins what the narrower program of the probe project rests on (lint-probes.ts): its
// tsconfig.json holds the probe files only, with the project's own settings, and no file
// of src/ that this program leaves out can change the types of a probe, since every one
// is a module with no ambient declaration.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import ts from 'typescript';
import { afterAll, describe, expect, it } from 'vitest';

import { createProbes, PROBE_PATHS, PROBE_TIMEOUT_MS } from './lint-probes';

const ROOT = path.join(import.meta.dirname, '..');
const SOURCES = /\.[cm]?tsx?$/u;
// A file of the copied src/ that a caller lints itself, as eslint-format-rule.test.ts does.
const OWN_FILE = 'src/lib/wording/numbers.ts';
// What the probe project holds beside the copy of src/ and the probe files.
const SETTINGS = new Set(['package.json', 'tsconfig.json', 'tsconfig.project.json']);

// The compiler options that hold an absolute path, which differs from one folder to the other.
const PATH_OPTIONS = new Set(['configFilePath', 'pathsBasePath', 'tsBuildInfoFile']);

const { project, remove } = createProbes([OWN_FILE]);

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

/** `options` without those that hold an absolute path. */
function withoutPaths(options: ts.CompilerOptions = {}): ts.CompilerOptions {
  return Object.fromEntries(Object.entries(options).filter(([key]) => !PATH_OPTIONS.has(key)));
}

/** The paths, relative to `folder` and with forward slashes, of the files below it. */
function filesBelow(folder: string): readonly string[] {
  return readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative(folder, path.join(entry.parentPath, entry.name)))
    .map((file) => file.split(path.sep).join('/'));
}

/** How a module declaration is written when it reaches past its file: undefined for a namespace. */
function ambientName(statement: ts.ModuleDeclaration): string | undefined {
  if ((statement.flags & ts.NodeFlags.GlobalAugmentation) !== 0) {
    return 'declare global';
  }
  return ts.isStringLiteral(statement.name) ? `declare module '${statement.name.text}'` : undefined;
}

/** The ambient declarations of `text`, as the file `file` of src/: what a probe cannot see. */
function ambientDeclarations(file: string, text: string): readonly string[] {
  const kind = file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, false, kind);
  const modules = source.statements.filter((statement) => ts.isModuleDeclaration(statement));
  const declarations = modules
    .map((statement) => ambientName(statement))
    .filter((name) => name !== undefined);
  const script = ts.isExternalModule(source) ? [] : ['no top-level import or export'];
  return [...script, ...declarations].map(
    (problem) =>
      `${file}: ${problem}. The lint probes would not see it: include the file in the probe project.`,
  );
}

describe('the program of the probe project', { timeout: PROBE_TIMEOUT_MS }, () => {
  afterAll(remove);

  const config = parse(path.join(project, 'tsconfig.json'));

  it("roots the program in the probe files and the caller's own files, nothing else", () => {
    const roots = config?.fileNames.map((file) => path.relative(project, file)) ?? [];

    expect(roots).toHaveLength(PROBE_PATHS.length + 1);
    expect(new Set(roots)).toStrictEqual(new Set([...PROBE_PATHS, OWN_FILE]));
  });

  it('holds every file the probe project writes outside the copy of src/', () => {
    const written = filesBelow(project).filter(
      (file) =>
        !file.startsWith('node_modules/') &&
        !SETTINGS.has(file) &&
        !(file.startsWith('src/') && existsSync(path.join(ROOT, file))),
    );

    expect(written.length).toBeGreaterThan(0);
    expect(PROBE_PATHS).toStrictEqual(expect.arrayContaining(written));
  });

  it("keeps the project's compiler options, through extends", () => {
    const own = parse(path.join(ROOT, 'tsconfig.json'));

    expect(config?.options.paths).toStrictEqual({ '@/*': ['./src/*'], '@data/*': ['./data/*'] });
    expect(withoutPaths(config?.options)).toStrictEqual(withoutPaths(own?.options));
  });
});

// The first test parses every file of src/, over a thousand, which a busy runner can slow
// down past the default timeout.
describe('the files of src/ that the program of the probes leaves out', { timeout: 30_000 }, () => {
  it('are modules with no ambient declaration, so none changes the types of a probe', () => {
    const problems = filesBelow(path.join(ROOT, 'src'))
      .filter((file) => SOURCES.test(file))
      .flatMap((file) =>
        ambientDeclarations(`src/${file}`, readFileSync(path.join(ROOT, 'src', file), 'utf8')),
      );

    expect(problems).toStrictEqual([]);
  });

  it.each([
    ['a script file', 'const answer = 42;\n', 'no top-level import or export'],
    [
      'declare global',
      'export {};\ndeclare global {\n  const answer: number;\n}\n',
      'declare global',
    ],
    [
      'declare module',
      "export {};\ndeclare module 'probe' {\n  const answer: number;\n}\n",
      "declare module 'probe'",
    ],
  ])('names %s, and says that the probes would not see it', (_kind, text, problem) => {
    expect(ambientDeclarations('src/lib/probe/probe.ts', text)).toStrictEqual([
      `src/lib/probe/probe.ts: ${problem}. The lint probes would not see it: include the file in the probe project.`,
    ]);
  });

  it.each([
    ['a module', "import { now } from '@/lib/time';\n\nexport const at = now;\n"],
    ['a local namespace', 'export {};\ndeclare namespace Probe {\n  const answer: number;\n}\n'],
  ])('lets %s pass', (_kind, text) => {
    expect(ambientDeclarations('src/lib/probe/probe.tsx', text)).toStrictEqual([]);
  });
});

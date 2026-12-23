/**
 * The harness of the lint policy probes. Probes are real files in a temporary copy of
 * the project, linted with the full configuration, type-aware rules included. Each kind
 * lives beside what it probes:
 *
 * - eslint.config.test.ts: the module rules and the other guarantees of eslint.config.ts;
 * - scripts/route-shells.test.ts: the shell rules, beside the list of route shells;
 * - scripts/eslint-playwright.test.ts: the end-to-end specs and their helpers;
 * - scripts/eslint-test-support.test.ts: the test support kept out of production code;
 * - scripts/eslint-address-tables.test.ts: the address tables of the link check, the only
 *   files that may hold an IP literal;
 * - scripts/eslint-library-gaps.test.ts: the unicorn rules that ask for a method that the
 *   project's ECMAScript library does not declare;
 * - scripts/eslint-document-title.test.ts: the one title of every document;
 * - scripts/eslint-screen-parts.test.ts: the values that the parts of screen-parts import;
 * - scripts/eslint-plugin.test.ts: the comments and directives that switch a check off,
 *   and the rules of the `egoscope` plugin that have no file of their own;
 * - scripts/vitest-names.test.ts, vitest-holders.test.ts, eslint-time-rules.test.ts,
 *   eslint-format-rule.test.ts, eslint-module-order.test.ts,
 *   eslint-hermetic-routes.test.ts, eslint-raw-elements.test.ts,
 *   eslint-database-hooks.test.ts and eslint-drizzle-classes.test.ts: the plugin's rules of
 *   the files that they test.
 * typescript-estree's automatic single-run mode is off: under CI=true it would
 * reuse an isolated program across the many lints of one probe path.
 * The TypeScript program of the probe project holds the probe files, the caller's own files
 * and one root that imports the packages whose declarations reach past their own file, such
 * as next/types/global.d.ts, which types process.env.NODE_ENV. It builds a few seconds faster
 * than the program of the whole copy of src/, and holds the same global declarations, which
 * lint-probes.test.ts checks: so a probe sees the same types as a real file at its path.
 */
import {
  copyFileSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { ESLint } from 'eslint';
import { createTypeScriptImportResolver } from 'eslint-import-resolver-typescript';

import { layerZones } from '../eslint.config';
import { SHELL_KINDS } from './route-shells';

import type { Linter } from 'eslint';

export type Probes = Readonly<{
  /** The temporary project. */
  project: string;
  /** The linter of the temporary project. */
  eslint: ESLint;
  /**
   * Lints `code` as the content of `file`, a probe file or one of the caller's own files, and
   * throws when the probe does not parse.
   */
  lint: (file: string, code: string) => Promise<readonly Linter.LintMessage[]>;
  /** The rules that report a problem in `code`, linted as `file`. */
  ruleIds: (file: string, code: string) => Promise<readonly (string | null)[]>;
  /** Deletes the temporary project. */
  remove: () => void;
}>;

const ROOT = path.join(import.meta.dirname, '..');
const TS_FILES = ['**/*.{ts,tsx,mts,cts}'];
/** One probe path per route-shell file name, such as src/app/probe/page.tsx. */
export const SHELL_PROBES: readonly string[] = SHELL_KINDS.flatMap((kind) =>
  kind.names.map((name) => `src/app/probe/${name}.tsx`),
);

// Every path a probe lints. Each exists on disk before the first lint, so that the
// TypeScript project service sees it.
const PROBE_FILES: readonly string[] = [
  ...SHELL_PROBES,
  'e2e/fixtures.ts',
  'e2e/smoke.spec.ts',
  'scripts/probe.ts',
  'scripts/signal-relay.ts',
  'scripts/with-lock.ts',
  'src/app/api/test/probe/route.ts',
  'src/app/page-helper.ts',
  'src/app/players/[playerId]/page.tsx',
  'src/app/players/page.tsx',
  'src/app/probe/helper.ts',
  'src/app/probe/probe-view.test.tsx',
  'src/app/probe/probe-view.tsx',
  'src/app/probe/route.ts',
  'src/lib/Bad_Module/probe.ts',
  'src/lib/ai-exchange/probe.test.ts',
  'src/lib/ai-exchange/probe.ts',
  'src/lib/ai-exchange/research-result/probe.test.ts',
  // No such file exists yet: a probe stands for the shared types of the module.
  'src/lib/ai-exchange/types.ts',
  'src/lib/env/index.ts',
  'src/lib/env/probe.ts',
  'src/lib/link-check/http.test.ts',
  'src/lib/link-check/http.ts',
  'src/lib/log/console-sink.ts',
  'src/lib/log/probe.ts',
  'src/lib/log/sinks/probe.ts',
  'src/lib/outbound-addresses/address-rules.test.ts',
  'src/lib/outbound-addresses/address-rules.ts',
  'src/lib/probe/BadName.ts',
  'src/lib/probe/probe-view.tsx',
  'src/lib/probe/probe.test.ts',
  'src/lib/probe/probe.ts',
  'src/lib/probe/use-probe.ts',
  'src/lib/stats-engine/performance/probe.test.ts',
  'src/lib/stats-engine/performance/probe.ts',
  'src/lib/stats-engine/probe.cts',
  'src/lib/stats-engine/probe.mts',
  'src/lib/stats-engine/probe.test.ts',
  'src/lib/stats-engine/probe.ts',
  'src/lib/stats-engine/view-probe.tsx',
  'src/lib/time/probe.ts',
  'src/lib/ui/figures/probe-view.tsx',
  'src/lib/ui/probe-view.tsx',
];

// Two modules that import each other: a cycle needs real files.
const CYCLE_FILES: Readonly<Record<string, string>> = {
  'src/lib/alpha/index.ts': "export { first } from './first';\n",
  'src/lib/alpha/first.ts':
    "import { second } from './second';\n\nexport const first = (): number => second() + 1;\n",
  'src/lib/alpha/second.ts':
    "import { first } from './first';\n\nexport const second = (): number => first() - 1;\n",
};

// The packages that the files of src/ import and whose declarations reach past their own
// file: next (process.env.NODE_ENV, '*.css', 'server-only'), vitest (chai's globals) and
// @testing-library/user-event (its DOM augmentations). lint-probes.test.ts names the files
// that a new one brings, when the program of the whole copy holds them and this one does not.
const GLOBAL_PACKAGES: readonly string[] = ['next', 'vitest', '@testing-library/user-event'];

// The root that brings these declarations into the program. In a dot folder, which the
// `**` of the project's own `include` never enters, so that the program of the whole copy,
// which lint-probes.test.ts compares with this one, holds them through src/ alone.
const GLOBALS_ROOT = '.probe/globals.ts';
const GLOBALS_IMPORTS = GLOBAL_PACKAGES.map((name) => `import type {} from '${name}';\n`).join('');

// The project's own tsconfig.json, which the probe project's extends.
const PROJECT_TSCONFIG = 'tsconfig.project.json';

/**
 * The probe project's tsconfig.json: the project's settings, with a program of the probe
 * files, the root of the packages' global declarations and `ownFiles` only, each path once,
 * since an own file may be a probe file too. A probe's other types come from its own
 * imports, so the files that none of them reaches would only make the program slower to
 * build.
 */
function writeTsconfig(project: string, ownFiles: readonly string[]): void {
  const include = [
    ...new Set([...PROBE_FILES, ...Object.keys(CYCLE_FILES), GLOBALS_ROOT, ...ownFiles]),
  ];
  const tsconfig = { extends: `./${PROJECT_TSCONFIG}`, include };
  writeFileSync(path.join(project, 'tsconfig.json'), `${JSON.stringify(tsconfig, null, 2)}\n`);
}

/** A temporary copy of the project's sources and settings, with every probe file in place. */
function createProbeProject(ownFiles: readonly string[]): string {
  const project = mkdtempSync(path.join(tmpdir(), 'egoscope-probes-'));
  cpSync(path.join(ROOT, 'src'), path.join(project, 'src'), { recursive: true });
  copyFileSync(path.join(ROOT, 'tsconfig.json'), path.join(project, PROJECT_TSCONFIG));
  copyFileSync(path.join(ROOT, 'package.json'), path.join(project, 'package.json'));
  writeTsconfig(project, ownFiles);
  symlinkSync(path.join(ROOT, 'node_modules'), path.join(project, 'node_modules'), 'dir');
  const placeholders = PROBE_FILES.map((file) => [file, 'export {};\n'] as const);
  const written = [
    ...placeholders,
    ...Object.entries(CYCLE_FILES),
    [GLOBALS_ROOT, GLOBALS_IMPORTS] as const,
  ];
  for (const [file, content] of written) {
    mkdirSync(path.dirname(path.join(project, file)), { recursive: true });
    writeFileSync(path.join(project, file), content);
  }
  return project;
}

/** The project's ESLint configuration, pointed at the temporary project. */
function createLinter(project: string): ESLint {
  return new ESLint({
    cwd: project,
    overrideConfigFile: path.join(ROOT, 'eslint.config.ts'),
    overrideConfig: [
      {
        files: TS_FILES,
        languageOptions: {
          parserOptions: { tsconfigRootDir: project, disallowAutomaticSingleRunInference: true },
        },
        settings: {
          'import-x/resolver-next': [
            createTypeScriptImportResolver({
              alwaysTryTypes: true,
              project: path.join(project, 'tsconfig.json'),
            }),
          ],
        },
      },
      {
        files: ['src/**/*.{ts,tsx,mts,cts}'],
        rules: { 'import-x/no-restricted-paths': layerZones(project) },
      },
    ],
  });
}

/**
 * The time limit of the tests of a suite of lint probes: two minutes, since the first lint
 * of a probe project builds its TypeScript program, which takes longer than Vitest's default
 * on a loaded machine. The hooks of the suite keep Vitest's default hook timeout.
 */
export const PROBE_TIMEOUT_MS = 120_000;

/**
 * Creates a temporary probe project and its linter. `ownFiles` are the other paths that the
 * caller lints, with `lint` or with `eslint` itself, files of the copied `src/` or files that
 * it writes before its first lint: the program holds them beside the probe files.
 */
export function createProbes(ownFiles: readonly string[] = []): Probes {
  const project = createProbeProject(ownFiles);
  const eslint = createLinter(project);
  const lintable = new Set([...PROBE_FILES, ...ownFiles]);
  const lint = async (file: string, code: string): Promise<readonly Linter.LintMessage[]> => {
    if (!lintable.has(file)) {
      throw new Error(
        `Add ${file} to PROBE_FILES or to the own files of createProbes, so that it exists before the first lint.`,
      );
    }
    const [result] = await eslint.lintText(code, { filePath: path.join(project, file) });
    const messages = result?.messages ?? [];
    const fatal = messages.find((message) => message.fatal === true);
    if (fatal !== undefined) {
      // A probe that does not parse would make "not reported" assertions pass vacuously.
      throw new Error(`Probe ${file} does not parse: ${fatal.message}`);
    }
    return messages;
  };
  return {
    project,
    eslint,
    lint,
    ruleIds: async (file, code) => {
      const messages = await lint(file, code);
      return messages.map((message) => message.ruleId);
    },
    remove: () => {
      rmSync(project, { recursive: true, force: true });
    },
  };
}

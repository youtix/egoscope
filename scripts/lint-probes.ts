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
 * - scripts/eslint-plugin.test.ts: the comments and directives that switch a check off,
 *   and the rules of the `egoscope` plugin that have no file of their own;
 * - scripts/vitest-names.test.ts, eslint-time-rules.test.ts, eslint-format-rule.test.ts,
 *   eslint-module-order.test.ts and eslint-hermetic-routes.test.ts: the plugin's rules
 *   of the files that they test.
 * typescript-estree's automatic single-run mode is off: under CI=true it would
 * reuse an isolated program across the many lints of one probe path.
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
  /** Lints `code` as the content of `file`, which must be in the list of probe files. */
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
  'src/lib/link-check/address-rules.test.ts',
  'src/lib/link-check/address-rules.ts',
  'src/lib/link-check/http.test.ts',
  'src/lib/link-check/http.ts',
  'src/lib/log/console-sink.ts',
  'src/lib/log/probe.ts',
  'src/lib/log/sinks/probe.ts',
  'src/lib/probe/BadName.ts',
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
];

// Two modules that import each other: a cycle needs real files.
const CYCLE_FILES: Readonly<Record<string, string>> = {
  'src/lib/alpha/index.ts': "export { first } from './first';\n",
  'src/lib/alpha/first.ts':
    "import { second } from './second';\n\nexport const first = (): number => second() + 1;\n",
  'src/lib/alpha/second.ts':
    "import { first } from './first';\n\nexport const second = (): number => first() - 1;\n",
};

/** A temporary copy of the project's sources and settings, with every probe file in place. */
function createProbeProject(): string {
  const project = mkdtempSync(path.join(tmpdir(), 'egoscope-probes-'));
  cpSync(path.join(ROOT, 'src'), path.join(project, 'src'), { recursive: true });
  for (const file of ['tsconfig.json', 'package.json']) {
    copyFileSync(path.join(ROOT, file), path.join(project, file));
  }
  symlinkSync(path.join(ROOT, 'node_modules'), path.join(project, 'node_modules'), 'dir');
  const placeholders = PROBE_FILES.map((file) => [file, 'export {};\n'] as const);
  for (const [file, content] of [...placeholders, ...Object.entries(CYCLE_FILES)]) {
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

/** Creates a temporary probe project and its linter. */
export function createProbes(): Probes {
  const project = createProbeProject();
  const eslint = createLinter(project);
  const lint = async (file: string, code: string): Promise<readonly Linter.LintMessage[]> => {
    if (!PROBE_FILES.includes(file)) {
      throw new Error(`Add ${file} to PROBE_FILES, so that it exists before the first lint.`);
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

// Proves what eslint.config.ts refuses in src/lib/screen-parts so that its barrel, which
// client components import, reaches no server code (scripts/eslint-screen-parts.ts): a value
// of any application module but the four safe ones; beside what it lets through, and the
// module rules that the areas of screen-parts keep. The probes are linted with the project's
// whole configuration, in the probe project of lint-probes.ts.
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { SCREEN_PARTS_SYNTAX } from './eslint-screen-parts';
import { createProbes, PROBE_TIMEOUT_MS } from './lint-probes';

const PART = 'src/lib/screen-parts/probe/probe.tsx';
const PART_TEST = 'src/lib/screen-parts/probe/probe.test.tsx';
const ROOT_FILE = 'src/lib/screen-parts/probe.ts';
const ROOT_TEST = 'src/lib/screen-parts/probe.test.ts';
const BARREL = 'src/lib/screen-parts/index.ts';
const OTHER_MODULE_FILE = 'src/lib/probe/probe.ts';
// The files that src/ does not hold: the barrel comes with the copy, the other module's file
// with the probe files.
const NEW_FILES = [PART, PART_TEST, ROOT_FILE, ROOT_TEST];
const { project, lint, remove } = createProbes([...NEW_FILES, BARREL]);

const GUARD_MESSAGES: ReadonlySet<string> = new Set(
  SCREEN_PARTS_SYNTAX.map((restriction) => restriction.message),
);
const VALUE_OF_NAVIGATION =
  "import { paths } from '@/lib/navigation';\n\nexport const home = paths.home();\n";

/** The number of problems that the guard itself reports in `code`, linted as `file`. */
async function refusals(file: string, code: string): Promise<number> {
  const messages = await lint(file, code);
  return messages.filter(
    ({ ruleId, message }) => ruleId === 'no-restricted-syntax' && GUARD_MESSAGES.has(message),
  ).length;
}

/** The messages that `rule` reports in `code`, linted as `file`, but for the guard's own. */
async function otherMessages(rule: string, file: string, code: string): Promise<readonly string[]> {
  const messages = await lint(file, code);
  return messages
    .filter(({ ruleId, message }) => ruleId === rule && !GUARD_MESSAGES.has(message))
    .map(({ message }) => message);
}

describe('the values that the parts of screen-parts import', { timeout: PROBE_TIMEOUT_MS }, () => {
  // Each file must exist before the first lint, so that the TypeScript project service sees it.
  beforeAll(() => {
    for (const file of NEW_FILES) {
      mkdirSync(path.dirname(path.join(project, file)), { recursive: true });
      writeFileSync(path.join(project, file), 'export {};\n');
    }
  });
  afterAll(remove);

  it.each([
    ['a value of navigation in a part', PART, VALUE_OF_NAVIGATION],
    [
      'a value of the database in a part',
      PART,
      "import { getDb } from '@/lib/db';\n\nexport const database = getDb();\n",
    ],
    [
      'an import that mixes a type and a value in a part',
      PART,
      "import { type NavigationEntry, paths } from '@/lib/navigation';\n\nexport const home: NavigationEntry['href'] = paths.home();\n",
    ],
    ['a re-export of a value in a part', PART, "export { paths } from '@/lib/navigation';\n"],
    [
      'an import() in a part',
      PART,
      "export const load = async (): Promise<unknown> => import('@/lib/navigation');\n",
    ],
    [
      'a module whose name only starts like an allowed one',
      PART,
      "import { timeline } from '@/lib/timeline';\n\nexport const line = timeline;\n",
    ],
    ['a value of navigation in a root file of the module', ROOT_FILE, VALUE_OF_NAVIGATION],
    ['a re-export of a value in the barrel', BARREL, "export { paths } from '@/lib/navigation';\n"],
  ])('refuses %s', async (_kind, file, code) => {
    expect(await refusals(file, code)).toBe(1);
  });

  it.each([
    ['ui', 'Badge'],
    ['wording', 'sentence'],
    ['time', 'formatInstant'],
    ['result', 'ok'],
  ])('allows a value of %s in a part', async (module, name) => {
    const code = `import { ${name} } from '@/lib/${module}';\n\nexport const probe = ${name};\n`;

    expect(await refusals(PART, code)).toBe(0);
  });

  it.each([
    [
      'a type of taxonomy in a part',
      PART,
      "import type { ChecklistPoint } from '@/lib/taxonomy';\n\nexport type Probe = ChecklistPoint;\n",
    ],
    [
      'a type of navigation in a part',
      PART,
      "import type { NavigationEntry } from '@/lib/navigation';\n\nexport type Probe = NavigationEntry;\n",
    ],
    [
      'a re-export of a type in a part',
      PART,
      "export type { NavigationEntry } from '@/lib/navigation';\n",
    ],
    ['a value of navigation in the test of a part', PART_TEST, VALUE_OF_NAVIGATION],
    ['a value of navigation in a test at the root of the module', ROOT_TEST, VALUE_OF_NAVIGATION],
    ['a value of navigation in another module', OTHER_MODULE_FILE, VALUE_OF_NAVIGATION],
  ])('allows %s', async (_kind, file, code) => {
    expect(await refusals(file, code)).toBe(0);
  });

  it.each([
    {
      name: 'a deep import in a part',
      file: PART,
      code: "import { Button } from '@/lib/ui/button';\n\nexport const probe = Button;\n",
      message: /through its public API/,
    },
    {
      name: 'a deep import in a root file',
      file: ROOT_FILE,
      code: "import { Button } from '@/lib/ui/button';\n\nexport const probe = Button;\n",
      message: /through its public API/,
    },
    {
      name: 'a relative exit from the module in a part',
      file: PART,
      code: "import { env } from '../../env/server-env';\n\nexport const probe = env;\n",
      message: /Relative imports stay inside the module/,
    },
    {
      name: 'a relative exit from the module in a root file',
      file: ROOT_FILE,
      code: "import { env } from '../env/server-env';\n\nexport const probe = env;\n",
      message: /Relative imports stay inside the module/,
    },
    {
      name: 'a relative exit from the module in the barrel',
      file: BARREL,
      code: "export { env } from '../env/server-env';\n",
      message: /Relative imports stay inside the module/,
    },
  ])('still refuses $name', async ({ file, code, message }) => {
    expect(await otherMessages('no-restricted-imports', file, code)).toStrictEqual([
      expect.stringMatching(message),
    ]);
  });

  it('still lets a part import a file at the root of its module', async () => {
    const code = "import { probe } from '../probe';\n\nexport const again = probe;\n";

    expect(await otherMessages('no-restricted-imports', PART, code)).toStrictEqual([]);
  });

  it('still refuses an enum in a part', async () => {
    const code = 'export enum Side {\n  Home,\n  Away,\n}\n';

    expect(await otherMessages('no-restricted-syntax', PART, code)).toStrictEqual([
      expect.stringMatching(/^No enums/),
    ]);
  });

  it('still refuses a declaration in the barrel', async () => {
    const code = 'export const probe = 1;\n';

    expect(await otherMessages('no-restricted-syntax', BARREL, code)).toStrictEqual([
      expect.stringMatching(/^A module's index\.ts only re-exports/),
    ]);
  });
});

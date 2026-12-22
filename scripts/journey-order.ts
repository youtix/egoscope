/**
 * The order of the account journeys: the journeys that change the account, or a state of the
 * whole installation that no instance isolates, run in the account project of
 * playwright.config.ts, on a server of their own, one after another. The project runs one
 * file, the list `ACCOUNT_ORDER`, which imports the function that each journey file exports
 * and calls it, in the order of `ACCOUNT_JOURNEYS`, then ends with the closing check;
 * journey-order.test.ts pins both.
 */

/** The list of the account journeys, the one file that the account project runs. */
export const ACCOUNT_ORDER = 'account/journey-order.spec.ts';

/** The journey files of e2e/account/, without `.spec.ts`, in the order they run. */
export const ACCOUNT_JOURNEYS: readonly string[] = [
  'access-journeys',
  'after-access',
  'settings-display',
  'settings-account',
];

/** The journeys that a list calls, by file, in its order, and what is wrong in it. */
type JourneyOrder = Readonly<{ files: readonly string[]; problems: readonly string[] }>;

/** What the lines of a journey list read so far brought. */
type Reading = { imported: Map<string, string>; called: Set<string>; files: string[] };

// Where the list stands, as a problem names it.
const LIST = `e2e/${ACCOUNT_ORDER}`;
// The import of the function of a journey file, and the call of such a function.
const IMPORT =
  /^import \{ (?<name>[a-z][A-Za-z]*) \} from '\.\/(?<file>[a-z]+(?:-[a-z]+)*)\.spec';$/u;
const CALL = /^(?<name>[a-z][A-Za-z]*)\(\);$/u;
// A hyphen and the letter after it, which the camelCase name of a file writes as a capital.
const HYPHENATED = /-(?<letter>[a-z])/gu;
// The test that ends the list, once every journey ran: the owner still logs in, so the last
// journey left the account as it found it. A spec file holds a test, as lint asks.
const CLOSING_CHECK = [
  "test.describe('the end of the account journeys', () => {",
  "  test('finds the account as the access journeys left it', async ({ page }) => {",
  '    await logInAsOwner(page);',
  "    await expect(page.getByRole('heading', { level: 1, name: 'Home' })).toBeVisible();",
  '  });',
  '});',
  '',
].join('\n');
// The imports of the closing check, which the list holds beside those of the journeys.
const CHECK_IMPORTS: ReadonlySet<string> = new Set([
  "import { expect, test } from '../fixtures/test';",
  "import { logInAsOwner } from './account-state';",
]);
const NEITHER = 'is neither a comment, an import of a journey nor a call of one';

/** The name of the function that the journey file `file` exports: `after-access`, `afterAccess`. */
function functionOf(file: string): string {
  return file.replaceAll(HYPHENATED, (_hyphenated, letter: string) => letter.toUpperCase());
}

/** What is wrong with the import of `name` from the journey file `file`, if anything. */
function importProblem(name: string, file: string, reading: Reading): string | undefined {
  if (name !== functionOf(file)) {
    return `imports ${name} from ./${file}.spec, which is not the function named after that file`;
  }
  reading.imported.set(name, file);
  return undefined;
}

/** What is wrong with the call of `name`, given the lines above it, if anything. */
function callProblem(name: string, reading: Reading): string | undefined {
  const file = reading.imported.get(name);
  if (file === undefined) {
    return `calls ${name}, which no import above brings`;
  }
  if (reading.called.has(name)) {
    return `calls ${name} again`;
  }
  reading.called.add(name);
  reading.files.push(file);
  return undefined;
}

/** Whether `line` passes whatever stands above it: a blank line, a comment, a check's import. */
function isFree(line: string): boolean {
  return line === '' || line.startsWith('//') || CHECK_IMPORTS.has(line);
}

/** What is wrong with `line` of a journey list, given the lines above it, if anything. */
function problemOf(line: string, reading: Reading): string | undefined {
  if (isFree(line)) {
    return undefined;
  }
  const imported = IMPORT.exec(line)?.groups;
  if (imported !== undefined) {
    return importProblem(imported['name'] ?? '', imported['file'] ?? '', reading);
  }
  const name = CALL.exec(line)?.groups?.['name'];
  return name === undefined ? NEITHER : callProblem(name, reading);
}

/**
 * Reads the journey list `source`, the text of e2e/account/journey-order.spec.ts: the journey
 * files that it calls, in its order, and its problems, each `<file>:<line>: <what>`. A blank
 * line, a `//` comment and an import of the closing check pass; an import brings the function
 * named in camelCase after its file; a call calls a function imported above, once; anything
 * else is a problem, and the list ends with the closing check.
 */
export function journeyOrder(source: string): JourneyOrder {
  const isClosed = source.endsWith(CLOSING_CHECK);
  const lines = (isClosed ? source.slice(0, -CLOSING_CHECK.length) : source).split('\n');
  const reading: Reading = { imported: new Map(), called: new Set(), files: [] };
  const problems: string[] = [];
  for (const [index, line] of lines.entries()) {
    const problem = problemOf(line, reading);
    if (problem !== undefined) {
      problems.push(`${LIST}:${String(index + 1)}: ${problem}`);
    }
  }
  if (!isClosed) {
    problems.push(`${LIST}:${String(lines.length)}: ends without the closing check`);
  }
  return { files: reading.files, problems };
}

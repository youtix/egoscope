// Proves the opt-outs of eslint-library-gaps.ts: the four unicorn rules that ask for a method
// that the ES2024 library of tsconfig.json and tsconfig.pure-core.json does not declare report
// nothing, while unicorn/prefer-spread, which stays, still refuses `Array.from(map.keys())`.
// Each body of code below was reported by its rule while the rule was on. The probes are
// linted with the full configuration in the probe project of lint-probes.ts.
import { afterAll, describe, expect, it } from 'vitest';

import { createProbes, PROBE_TIMEOUT_MS } from './lint-probes';

const { ruleIds, remove } = createProbes();

// The body of each row, one statement per line.
const ZIP = [
  'const LEFT = [1];',
  'const RIGHT = [2];',
  'for (let index = 0; index < Math.min(LEFT.length, RIGHT.length); index += 1) {',
  '  expect(LEFT[index]).not.toBe(RIGHT[index]);',
  '}',
];
const FROM_ASYNC = [
  'const collect = async (rows: AsyncIterable<number>): Promise<number[]> => {',
  '  const found: number[] = [];',
  '  for await (const row of rows) {',
  '    found.push(row);',
  '  }',
  '  return found;',
  '};',
  'void collect;',
];

describe('the unicorn rules that the ES2024 library lacks', { timeout: PROBE_TIMEOUT_MS }, () => {
  afterAll(remove);

  // The ES2024 library has no Iterator#toArray, so unicorn/prefer-iterator-to-array is off
  // and prefer-spread stays; it has no iterator helpers, no Iterator.zip and no
  // Array.fromAsync either, so unicorn/prefer-iterator-helpers, prefer-iterator-zip and
  // prefer-array-from-async are off too.
  it.each([
    ['unicorn/prefer-', 'void [...MAP.keys()];', []],
    ['unicorn/prefer-', 'void Array.from(MAP.keys());', ['unicorn/prefer-spread']],
    ['unicorn/prefer-', 'void [...MAP.keys()].some((key) => key > 1);', []],
    ['unicorn/prefer-', ZIP.join('\n'), []],
    ['unicorn/prefer-', FROM_ASYNC.join('\n'), []],
  ])('report, of the rules %s, on the test body %s: %j', async (prefix, body, rules) => {
    const code = `import { describe, expect, expectTypeOf, it } from 'vitest';\n\nconst MAP = new Map([[1, 2]]);\n\ndescribe('probe', () => {\n  it('checks', () => {\n    ${body}\n  });\n});\n`;
    const reported = await ruleIds('src/lib/probe/probe.test.ts', code);

    expect(reported.filter((rule) => rule?.startsWith(prefix) === true)).toStrictEqual(rules);
  });
});

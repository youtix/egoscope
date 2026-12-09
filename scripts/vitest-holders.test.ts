// Proves that no-skipped-tests follows what vitest-holders.ts says a name or a pattern passes
// on unchanged: the test context's skip read without a call, the rest of a declarator's
// pattern, a type assertion on the way, and a default value inside a nested pattern. Beside
// each refused form, a value of one's own read the same way passes. The other probes of the
// rule are in vitest-names.test.ts and eslint-plugin.test.ts. Deliberate violations are
// linted in the probe project of lint-probes.ts.
import { afterAll, describe, expect, it } from 'vitest';

import { createProbes, PROBE_TIMEOUT_MS } from './lint-probes';

const { ruleIds, remove } = createProbes();
const FILE = 'src/lib/probe/probe.test.ts';
const RULE = 'egoscope/no-skipped-tests';

/** A test file whose suite holds `body`. */
const inTest = (body: string): string =>
  `import { describe, expect, it } from 'vitest';\n\ndescribe('probe', () => {\n${body}\n});\n`;

/** A test whose callback receives the test context as `parameter` and runs `statements`. */
const inContext = (statements: string, parameter = 'context'): string =>
  inTest(`  it('skips', (${parameter}) => {\n${statements}\n  });`);

/** How many times the rule reports a problem in `code`. */
async function reports(code: string): Promise<number> {
  const rules = await ruleIds(FILE, code);
  return rules.filter((rule) => rule === RULE).length;
}

describe('no-skipped-tests through the holders', { timeout: PROBE_TIMEOUT_MS }, () => {
  afterAll(remove);

  it.each([
    ['held in a variable, then called', '    const pass = context.skip;\n    pass();'],
    ['called through call()', '    context.skip.call(context);'],
    ['held in an array, then called', '    [context.skip][0]();'],
    ['read from the rest of a pattern', '    const { ...rest } = context;\n    rest.skip();'],
    [
      'read from the rest of a pattern beside a key',
      '    const { task, ...rest } = context;\n    rest.skip();',
    ],
    [
      'read from a variable that holds the context under a type assertion',
      '    const current = context as typeof context;\n    current.skip();',
    ],
    ['read under a type assertion', '    (context as typeof context).skip();'],
    ['read under an angle-bracket type assertion', '    (<typeof context>context).skip();'],
    ['read under a non-null assertion', '    context!.skip();'],
    [
      'destructured from the context under a type assertion',
      '    const { skip } = context as typeof context;\n    skip();',
    ],
    [
      'destructured from the context given as the default value of a nested pattern',
      '    const { missing: { skip } = context }: { missing?: typeof context } = {};\n    skip();',
    ],
  ])("rejects the test context's skip %s, once", async (_kind, statements) => {
    expect(await reports(inContext(statements))).toBe(1);
  });

  it("rejects the test context's skip destructured in the parameter, then called under a type assertion, once", async () => {
    expect(await reports(inContext('    (skip as () => void)();', '{ skip }'))).toBe(1);
  });

  it.each([
    ['from it, with a default value of its own', 'const { concurrent: { skip } = {} } = it;'],
    [
      'from it given as the default value',
      'const { missing: { skip } = it }: { missing?: typeof it } = {};',
    ],
  ])('rejects a skip destructured in a nested pattern %s, once', async (_kind, declaration) => {
    const body = `  ${declaration}\n  skip('runs', () => undefined);`;

    expect(await reports(inTest(body))).toBe(1);
  });

  it('lets a test read and call the members of its context other than skip', async () => {
    const statements = [
      '    const { name } = context.task;',
      "    context.expect(name).toBe('skips');",
    ].join('\n');

    expect(await reports(inContext(statements))).toBe(0);
  });

  it('lets a row of a table read a skip key of its own through a rest and a type assertion', async () => {
    const body = [
      "  it.each([{ skip: (count: number): number => count }])('reads', (row) => {",
      '    const { ...rest } = row;',
      '    const current = row as typeof row;',
      '    expect(rest.skip(1) + current.skip(1)).toBe(2);',
      '  });',
    ].join('\n');

    expect(await reports(inTest(body))).toBe(0);
  });

  it('lets a test call a function of its own named skip under a type assertion', async () => {
    const statements = [
      '    const skip = (count: number): number => count + 1;',
      '    expect((skip as (count: number) => number)(1)).toBe(2);',
    ].join('\n');

    expect(await reports(inContext(statements))).toBe(0);
  });

  it('lets a test read a nested default value of its own', async () => {
    const statements = [
      '    const settings: { retry?: { skip: number } } = {};',
      '    const { retry: { skip } = { skip: 1 } } = settings;',
      '    expect(skip).toBe(1);',
    ].join('\n');

    expect(await reports(inContext(statements))).toBe(0);
  });

  it.each([
    [
      'the rest of a nested pattern of the context',
      '    const { cursor: { ...reader } } = context;\n    expect(reader.skip(2)).toBe(3);',
    ],
    [
      'a nested key of the context with a default value of its own',
      '    const { cursor: { skip } = reader } = context;\n    expect(skip(2)).toBe(3);',
    ],
    [
      'a key nested twice in a context given as a default value',
      '    const { outer: { task: { skip } } = context }: { outer?: typeof context } = {};\n    expect(skip).toBeUndefined();',
    ],
  ])(
    'lets a test made by it.extend() read %s, which is no skip of the test context',
    async (_kind, statements) => {
      const body = [
        '  type Reader = Readonly<{ skip: (count: number) => number }>;',
        '  const reader: Reader = { skip: (count: number): number => count + 1 };',
        '  const pagedTest = it.extend({ cursor: { skip: (count: number): number => count + 1 } });',
        "  pagedTest('reads', (context) => {",
        statements,
        '  });',
      ].join('\n');

      expect(await reports(inTest(body))).toBe(0);
    },
  );
});

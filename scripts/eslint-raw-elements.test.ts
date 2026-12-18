// Proves what the no-raw-elements rule of eslint-raw-elements.ts refuses in a screen, a test
// file and a module of src/lib outside src/lib/ui/, beside what it lets through: the
// components of @/lib/ui, the other elements, and everything inside src/lib/ui/.
// Deliberate violations are linted in the probe project of lint-probes.ts.
import { afterAll, describe, expect, it } from 'vitest';

import { createProbes, PROBE_TIMEOUT_MS } from './lint-probes';

const { lint, remove } = createProbes();
const RULE = 'egoscope/no-raw-elements';
const SCREEN = 'src/app/probe/probe-view.tsx';
const SCREEN_TEST = 'src/app/probe/probe-view.test.tsx';
const MODULE_VIEW = 'src/lib/probe/probe-view.tsx';
const UI_COMPONENT = 'src/lib/ui/probe-view.tsx';
const UI_FIGURE = 'src/lib/ui/figures/probe-view.tsx';

const ELEMENTS: readonly (readonly [element: string, components: string])[] = [
  ['button', '`Button`, `CopyButton` or `ShareButton`, or `LinkButton` for a link'],
  ['input', '`TextInput`, `PasswordInput`, `DateInput`, `Checkbox`, `RadioGroup` or `Switch`'],
  ['select', '`Select`'],
  ['textarea', '`Textarea` or `PasteArea`'],
  ['dialog', '`Dialog` or `ConfirmDialog`'],
  ['form', '`Form`, with its `FormField`s, or `FilterForm` for a filter'],
  ['details', '`Disclosure`'],
  ['summary', '`Disclosure`'],
];

type Refusal = Readonly<{ message: string; line: number }>;

/** The refusal that the rule gives, at `line`, for the native `element`. */
const refusal = (element: string, components: string, line: number): Refusal => ({
  message: `A screen is built from \`@/lib/ui\`, so write ${components} in place of \`<${element}>\` (CLAUDE.md, "Design system").`,
  line,
});

const NEXT_FORM_REFUSAL: Refusal = {
  message:
    'A screen is built from `@/lib/ui`, so build a filter on `FilterForm` of `@/lib/ui`, not on `next/form` (CLAUDE.md, "Design system").',
  line: 1,
};

/** A component whose markup is `markup`, on the third line, after one import line. */
const view = (markup: string, imports = ''): string =>
  `${imports}\nexport const ProbeView = (): unknown => (\n  ${markup}\n);\n`;

/** The refusals of the rule on `code`, linted as `file`: each message with its line. */
async function refusals(file: string, code: string): Promise<readonly Refusal[]> {
  const messages = await lint(file, code);
  return messages
    .filter((message) => message.ruleId === RULE)
    .map(({ message, line }) => ({ message, line }));
}

describe('no-raw-elements: a screen is built from @/lib/ui', { timeout: PROBE_TIMEOUT_MS }, () => {
  afterAll(remove);

  it.each(ELEMENTS)(
    'refuses a raw <%s> in a screen, naming the components that replace it',
    async (element, components) => {
      await expect(refusals(SCREEN, view(`<${element}>Label</${element}>`))).resolves.toStrictEqual(
        [refusal(element, components, 3)],
      );
    },
  );

  it.each(ELEMENTS)('refuses a self-closing <%s> in a screen', async (element, components) => {
    await expect(refusals(SCREEN, view(`<${element} name="probe" />`))).resolves.toStrictEqual([
      refusal(element, components, 3),
    ]);
  });

  it('refuses each raw element of a form, one report apiece', async () => {
    const code = view('<form>\n    <input />\n    <button>Save</button>\n  </form>');

    await expect(refusals(SCREEN, code)).resolves.toStrictEqual([
      refusal('form', '`Form`, with its `FormField`s, or `FilterForm` for a filter', 3),
      refusal(
        'input',
        '`TextInput`, `PasswordInput`, `DateInput`, `Checkbox`, `RadioGroup` or `Switch`',
        4,
      ),
      refusal('button', '`Button`, `CopyButton` or `ShareButton`, or `LinkButton` for a link', 5),
    ]);
  });

  it('refuses a raw <button> in a test file outside src/lib/ui/', async () => {
    await expect(refusals(SCREEN_TEST, view('<button>Save</button>'))).resolves.toStrictEqual([
      refusal('button', '`Button`, `CopyButton` or `ShareButton`, or `LinkButton` for a link', 3),
    ]);
  });

  it('refuses a raw <button> in a module of src/lib other than ui', async () => {
    await expect(refusals(MODULE_VIEW, view('<button>Save</button>'))).resolves.toStrictEqual([
      refusal('button', '`Button`, `CopyButton` or `ShareButton`, or `LinkButton` for a link', 3),
    ]);
  });

  it('refuses the import of next/form in a screen, naming FilterForm', async () => {
    const code = "import Form from 'next/form';\n\nexport const ProbeView = Form;\n";

    await expect(refusals(SCREEN, code)).resolves.toStrictEqual([NEXT_FORM_REFUSAL]);
  });

  it.each([UI_COMPONENT, UI_FIGURE])(
    'lets src/lib/ui/ write the eight elements, as %s does',
    async (file) => {
      const elements = ELEMENTS.map(([element]) => `<${element} />`).join('\n    ');
      const markup = `<>\n    ${elements}\n  </>`;

      await expect(refusals(file, view(markup))).resolves.toStrictEqual([]);
    },
  );

  it('lets src/lib/ui/ import next/form', async () => {
    const code = "import Form from 'next/form';\n\nexport const ProbeView = Form;\n";

    await expect(refusals(UI_COMPONENT, code)).resolves.toStrictEqual([]);
  });

  it('lets a screen import other modules of next', async () => {
    const code = "import Link from 'next/link';\n\nexport const ProbeView = Link;\n";

    await expect(refusals(SCREEN, code)).resolves.toStrictEqual([]);
  });

  it('lets a screen use Button, Form and Disclosure of @/lib/ui', async () => {
    const code = view(
      '<Form action={action} errorSummaryTitle="Fix">\n    <Button>Save</Button>\n    <Disclosure summary="More">Text</Disclosure>\n  </Form>',
      "import { Button, Disclosure, Form } from '@/lib/ui';\n\nconst action = (): void => undefined;",
    );

    await expect(refusals(SCREEN, code)).resolves.toStrictEqual([]);
  });

  it('lets a screen use a component named like a native element, capitalized', async () => {
    const code = view('<Input>\n    <Select />\n    <Summary />\n  </Input>');

    await expect(refusals(SCREEN, code)).resolves.toStrictEqual([]);
  });

  it.each([
    ['an anchor', '<a href="/players">Players</a>'],
    ['a div', '<div>Text</div>'],
    ['the title of an svg', '<svg>\n    <title>Chart</title>\n  </svg>'],
    ['an element named like an Object property', '<constructor />'],
    ['a member element', '<ui.button />'],
    ['a namespaced element', '<svg:button />'],
  ])('lets a screen write %s', async (_kind, markup) => {
    await expect(refusals(SCREEN, view(markup))).resolves.toStrictEqual([]);
  });
});

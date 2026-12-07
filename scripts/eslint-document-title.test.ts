// Proves what eslint.config.ts refuses in src/app so that every document has one title,
// which no navigation removes (scripts/eslint-document-title.ts): a `title` that a
// `metadata` export or a `generateMetadata` gives, and a `<title>` element that neither
// an `<html>` nor an `<svg>` element holds; beside what it lets through. The probes are
// linted with the project's whole configuration, in the probe project of lint-probes.ts.
import { writeFileSync } from 'node:fs';
import path from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { DOCUMENT_TITLE_SYNTAX } from './eslint-document-title';
import { createProbes, PROBE_TIMEOUT_MS } from './lint-probes';

const PAGE = 'src/app/probe/page.tsx';
const VIEW = 'src/app/probe/probe-view.tsx';
const ROOT_LAYOUT = 'src/app/layout.tsx';
const GLOBAL_ERROR = 'src/app/global-error.tsx';
const { project, eslint, remove } = createProbes([PAGE, VIEW, ROOT_LAYOUT, GLOBAL_ERROR]);

// The three restrictions, in the order of DOCUMENT_TITLE_SYNTAX.
const KINDS = ['metadata', 'generateMetadata', 'element'] as const;
type Kind = (typeof KINDS)[number];

/** The restrictions of a single title that `code`, linted as `file`, breaks. */
async function findings(file: string, code: string): Promise<readonly Kind[]> {
  const [result] = await eslint.lintText(code, { filePath: path.join(project, file) });
  const messages = result?.messages ?? [];
  // A probe that does not parse would make "not reported" assertions pass vacuously.
  expect(messages.filter((message) => message.fatal === true)).toStrictEqual([]);
  return messages
    .filter((message) => message.ruleId === 'no-restricted-syntax')
    .map(
      (message) =>
        KINDS[
          DOCUMENT_TITLE_SYNTAX.findIndex((restriction) => restriction.message === message.message)
        ],
    )
    .filter((kind) => kind !== undefined);
}

/** A page whose module holds `declarations`, then its component, which renders `element`. */
const page = (declarations: string, element = '<main />'): string =>
  [
    "import type { Metadata } from 'next';",
    "import type { ReactNode } from 'react';",
    '',
    declarations,
    '',
    '/** The probe page. */',
    'export default function ProbePage(): ReactNode {',
    `  return ${element};`,
    '}',
    '',
  ].join('\n');

/** A module whose one component renders `element`. */
const view = (element: string): string =>
  [
    "import type { ReactNode } from 'react';",
    '',
    '/** The probe view. */',
    'export function ProbeView(): ReactNode {',
    `  return ${element};`,
    '}',
    '',
  ].join('\n');

/** A root document, the component `name`, which renders `element`. */
const documentRoot = (name: string, element: string): string =>
  [
    "import type { ReactNode } from 'react';",
    '',
    '/** The probe document. */',
    `export default function ${name}({ children }: Readonly<{ children: ReactNode }>): ReactNode {`,
    `  return ${element};`,
    '}',
    '',
  ].join('\n');

const GENERATED = (body: string): string =>
  `export async function generateMetadata(): Promise<Metadata> {\n  const isShown = await Promise.resolve(true);\n  ${body}\n}`;

describe('the single title of every document', { timeout: PROBE_TIMEOUT_MS }, () => {
  // The probe project copies src/, root layout included, but holds no global error: the
  // file must exist before the first lint, so that the TypeScript project service sees it.
  beforeAll(() => {
    writeFileSync(path.join(project, GLOBAL_ERROR), 'export {};\n');
  });
  afterAll(remove);

  it.each<Readonly<{ name: string; file: string; code: string; kind: Kind }>>([
    {
      name: 'a title in an annotated metadata export',
      file: PAGE,
      code: page("export const metadata: Metadata = { title: 'Players' };"),
      kind: 'metadata',
    },
    {
      name: 'a title in a metadata export written with satisfies',
      file: PAGE,
      code: page("export const metadata = { title: 'Players' } satisfies Metadata;"),
      kind: 'metadata',
    },
    {
      name: 'a title whose key is a string, among other keys of a metadata export',
      file: PAGE,
      code: page("export const metadata: Metadata = { description: 'All', 'title': 'Players' };"),
      kind: 'metadata',
    },
    {
      name: 'a title whose key is computed from a string, in a metadata export',
      file: PAGE,
      code: page("export const metadata: Metadata = { ['title']: 'Players' };"),
      kind: 'metadata',
    },
    {
      name: 'a title that generateMetadata returns',
      file: PAGE,
      code: page(GENERATED("return { title: isShown ? 'Players' : 'Gallery' };")),
      kind: 'generateMetadata',
    },
    {
      name: 'a title that generateMetadata returns written with satisfies',
      file: PAGE,
      code: page(GENERATED("return { title: 'Players' } satisfies Metadata;")),
      kind: 'generateMetadata',
    },
    {
      name: 'a title in the first branch of a conditional that generateMetadata returns',
      file: PAGE,
      code: page(GENERATED("return isShown ? { title: 'Players' } : {};")),
      kind: 'generateMetadata',
    },
    {
      name: 'a title in the second branch of a conditional that generateMetadata returns',
      file: PAGE,
      code: page(GENERATED("return isShown ? {} : { title: 'Players' };")),
      kind: 'generateMetadata',
    },
    {
      name: 'a title in a branch of a conditional that generateMetadata returns written with satisfies',
      file: PAGE,
      code: page(GENERATED("return isShown ? ({ title: 'Players' } satisfies Metadata) : {};")),
      kind: 'generateMetadata',
    },
    {
      name: 'a title that a generateMetadata arrow returns as its body',
      file: PAGE,
      code: page(
        "export const generateMetadata = async (): Promise<Metadata> => ({ title: 'Players' });",
      ),
      kind: 'generateMetadata',
    },
    {
      name: 'a title that a generateMetadata constant returns from its block',
      file: PAGE,
      code: page(
        "export const generateMetadata = async (): Promise<Metadata> => {\n  const isShown = await Promise.resolve(true);\n  return isShown ? { title: 'Players' } : {};\n};",
      ),
      kind: 'generateMetadata',
    },
    {
      name: 'a title element that a page renders',
      file: PAGE,
      code: page('', '<title>Players</title>'),
      kind: 'element',
    },
    {
      name: 'a title element that a component renders inside its markup',
      file: VIEW,
      code: view('<main><title>Players</title></main>'),
      kind: 'element',
    },
    {
      name: 'a title element that the root layout renders beside its html element',
      file: ROOT_LAYOUT,
      code: documentRoot(
        'RootLayout',
        '<><title>Egoscope</title><html lang="en"><body>{children}</body></html></>',
      ),
      kind: 'element',
    },
  ])('refuses $name', async ({ file, code, kind }) => {
    expect(await findings(file, code)).toStrictEqual([kind]);
  });

  it.each([
    [
      'the title element of the root layout, inside its html element',
      ROOT_LAYOUT,
      documentRoot(
        'RootLayout',
        '<html lang="en"><body><title>Egoscope</title>{children}</body></html>',
      ),
    ],
    [
      'the title element of the global error, which renders its own document',
      GLOBAL_ERROR,
      documentRoot(
        'GlobalError',
        '<html lang="en"><body><title>Egoscope</title>{children}</body></html>',
      ),
    ],
    [
      'the title of a drawing, inside its svg element',
      VIEW,
      view('<svg role="img"><title>The trend of the cases</title><path d="M0 0" /></svg>'),
    ],
    [
      'a nested title of a metadata export, which names a shared card',
      PAGE,
      page("export const metadata: Metadata = { openGraph: { title: 'Players' } };"),
    ],
    [
      'a nested title that generateMetadata returns',
      PAGE,
      page(GENERATED("return isShown ? { openGraph: { title: 'Players' } } : {};")),
    ],
    [
      'a metadata export without a title',
      PAGE,
      page("export const metadata: Metadata = { description: 'All the players' };"),
    ],
    [
      'a title key of an object that is not metadata',
      PAGE,
      page("const header = { title: 'Players' };", '<h1>{header.title}</h1>'),
    ],
    [
      'a title of an exported object that is not metadata',
      VIEW,
      `export const header = { title: 'Players' };\n\n${view('<h1>{header.title}</h1>')}`,
    ],
    [
      'a title of a local object named metadata, which Next.js does not read',
      VIEW,
      `const metadata = { title: 'Players' };\n\n${view('<h1>{metadata.title}</h1>')}`,
    ],
    [
      'a title that another function returns, declared or held by a constant',
      PAGE,
      page(
        "function heading(): { title: string } {\n  return { title: 'Players' };\n}\n\nconst subtitle = (): { title: string } => ({ title: heading().title });",
        '<h1>{subtitle().title}</h1>',
      ),
    ],
    ['a title attribute', VIEW, view('<abbr title="Points per game">PPG</abbr>')],
  ])('allows %s', async (_kind, file, code) => {
    expect(await findings(file, code)).toStrictEqual([]);
  });
});

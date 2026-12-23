/**
 * What eslint.config.ts refuses in src/lib/screen-parts so that its barrel stays free of
 * server code (module rule 3): the parts render inside client components, which import that
 * barrel, and one server-only file behind it breaks `next build`. So the module's non-test
 * files import values only from the application modules that reach no server code, and any
 * other module for its types alone, since an `import type` is erased whole.
 * eslint-screen-parts.test.ts probes each form, refused and allowed.
 */

/** A restriction of `no-restricted-syntax`. */
type SyntaxRestriction = Readonly<{ selector: string; message: string }>;

/** The modules of src/lib whose values a part may import, each with why it is safe. */
const SCREEN_PARTS_VALUE_MODULES: readonly string[] = [
  // Components: beside React, Base UI and `next/link` or `next/form`, it imports `wording` alone.
  'ui',
  // Texts and formatters: it imports nothing outside itself.
  'wording',
  // Dates and formatters: it imports `temporal-polyfill` alone.
  'time',
  // The shape of an expected failure: it imports nothing at all.
  'result',
];

// A source under `@/lib/` that is none of these modules, its slashes escaped for a selector.
const OTHER_MODULE = String.raw`/^@\/lib\/(?!(?:${SCREEN_PARTS_VALUE_MODULES.join('|')})$)/`;

const MESSAGE =
  'The parts of screen-parts render in client components, which import its barrel, so they import values only from `@/lib/ui`, `@/lib/wording`, `@/lib/time` and `@/lib/result`, and other modules with `import type`: take an address or a server value as a prop instead (module rule 3).';

/** The restrictions that keep server code out of the barrel, for the non-test files of screen-parts. */
export const SCREEN_PARTS_SYNTAX: readonly SyntaxRestriction[] = [
  // An import that mixes `type` and value specifiers is a value import too.
  `ImportDeclaration[importKind='value'][source.value=${OTHER_MODULE}]`,
  `ExportNamedDeclaration[exportKind='value'][source.value=${OTHER_MODULE}]`,
  `ImportExpression[source.value=${OTHER_MODULE}]`,
].map((selector) => ({ selector, message: MESSAGE }));

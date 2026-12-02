/**
 * What eslint.config.ts refuses in src/app so that every document has one title, which
 * no navigation removes (IHM-61, WCAG 2.4.2 "Page Titled"): the root layout renders it
 * as a `<title>` element, which React hoists into the head and which stays there, since
 * no navigation remounts the root layout. A title that Next.js's Metadata API gives
 * streams in after the head and leaves the document at each client navigation, until the
 * next one arrives. eslint-document-title.test.ts probes each form, refused and allowed.
 *
 * - No `title` key at the top of the object of a `metadata` export, whether annotated
 *   or written with `satisfies`, nor of an object that a `generateMetadata` returns, in
 *   either branch of a conditional included. A nested one, such as `openGraph.title`,
 *   names a shared card, not the document, and stays allowed.
 * - No `<title>` element, unless an `<html>` element holds it, as in the root layout
 *   and the global error, which render the document itself, or an `<svg>` element,
 *   whose title names a drawing.
 */

/** A restriction of `no-restricted-syntax`. */
type SyntaxRestriction = Readonly<{ selector: string; message: string }>;

// A `title` key, written as a name or as a string, but not computed.
const TITLE_KEY = "Property[computed=false]:matches([key.name='title'], [key.value='title'])";

// The object of a `metadata` export, annotated or written with `satisfies`.
const METADATA =
  "ExportNamedDeclaration > VariableDeclaration > VariableDeclarator[id.name='metadata']";
const METADATA_OBJECTS = [
  `${METADATA} > ObjectExpression`,
  `${METADATA} > TSSatisfiesExpression > ObjectExpression`,
];

// A `generateMetadata` function, declared or held by a constant, and the objects that it
// returns: from a `return` statement or as the body of an arrow, directly or as a branch
// of a conditional, written with `satisfies` or not.
const GENERATE_METADATA_CONSTANT = "VariableDeclarator[id.name='generateMetadata']";
const GENERATE_METADATA = `:matches(FunctionDeclaration[id.name='generateMetadata'], ${GENERATE_METADATA_CONSTANT} > :function)`;
const RETURNS = [
  `${GENERATE_METADATA} ReturnStatement`,
  `${GENERATE_METADATA_CONSTANT} > ArrowFunctionExpression`,
];
const RETURNED_OBJECTS = RETURNS.flatMap((returned) => [
  `${returned} > ObjectExpression`,
  `${returned} > TSSatisfiesExpression > ObjectExpression`,
  `${returned} > ConditionalExpression > ObjectExpression`,
  `${returned} > ConditionalExpression > TSSatisfiesExpression > ObjectExpression`,
]);

const WHY =
  'The root layout renders the one title of every document, as a `<title>` element that no navigation removes (IHM-61, WCAG 2.4.2)';

/** The restrictions that keep one title in every document, for the files of src/app. */
export const DOCUMENT_TITLE_SYNTAX: readonly SyntaxRestriction[] = [
  {
    selector: `:matches(${METADATA_OBJECTS.join(', ')}) > ${TITLE_KEY}`,
    message: `${WHY}: a \`metadata\` export gives no \`title\`, which Next.js would stream in after the head and drop at each navigation.`,
  },
  {
    selector: `:matches(${RETURNED_OBJECTS.join(', ')}) > ${TITLE_KEY}`,
    message: `${WHY}: \`generateMetadata\` returns no \`title\`, which Next.js would stream in after the head and drop at each navigation.`,
  },
  {
    selector:
      "JSXOpeningElement[name.name='title']:not(JSXElement[openingElement.name.name=/^(?:html|svg)$/u] JSXOpeningElement)",
    message: `${WHY}: no other file renders one, unless it renders the document itself in an \`<html>\` element, or a drawing whose \`<svg>\` holds it.`,
  },
];

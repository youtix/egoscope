/**
 * What a name or a pattern of a test file passes on unchanged, so that the
 * `no-skipped-tests` rule of eslint-plugin.ts follows the test context and Vitest's own
 * objects through it: a type assertion around a value, the rest of a declarator's own
 * pattern, and every value that a destructuring pattern reads from, the default values of
 * its nested patterns included. vitest-names.ts follows names through these helpers; this
 * file imports nothing from it.
 */
import { AST_NODE_TYPES } from '@typescript-eslint/utils';

import type { TSESLint, TSESTree } from '@typescript-eslint/utils';

/** An expression that changes only the type of the value it wraps. */
type TypeWrapper =
  | TSESTree.TSAsExpression
  | TSESTree.TSNonNullExpression
  | TSESTree.TSSatisfiesExpression
  | TSESTree.TSTypeAssertion;

const TYPE_WRAPPERS: ReadonlySet<AST_NODE_TYPES> = new Set([
  AST_NODE_TYPES.TSAsExpression,
  AST_NODE_TYPES.TSNonNullExpression,
  AST_NODE_TYPES.TSSatisfiesExpression,
  AST_NODE_TYPES.TSTypeAssertion,
]);

/**
 * A value that a pattern destructures, as written, type wrappers included, and whether a
 * property is a key of that value. The callers strip its type wrappers.
 */
export type Destructured = Readonly<{ holder: TSESTree.Expression; isKey: boolean }>;

/** Says whether `node` changes only the type of its value: `as`, `satisfies`, `!` or `<T>`. */
export const isTypeWrapper = (node: TSESTree.Node): node is TypeWrapper =>
  TYPE_WRAPPERS.has(node.type);

/** The value that `node` stands for once its type wrappers are stripped: `a` in `(a as B)!`. */
export function withoutTypes(node: TSESTree.Expression): TSESTree.Expression {
  return isTypeWrapper(node) ? withoutTypes(node.expression) : node;
}

/**
 * The value, its type wrappers stripped, that the variable of `definition` holds as a whole:
 * the declarator's value, for a name declared alone (`current` after
 * `const current = context as typeof context`) and for the rest of the declarator's own
 * pattern, which holds every member of the value but the keys before it (`rest` after
 * `const { task, ...rest } = context`). Any other name of a pattern, such as a key or the rest
 * of a nested pattern (`{ cursor: { ...reader } }`), holds no whole value.
 */
export function heldValue(
  definition: TSESLint.Scope.Definitions.VariableDefinition,
): TSESTree.Expression | undefined {
  const { id, init } = definition.node;
  const { parent } = definition.name;
  const isWhole =
    id.type === AST_NODE_TYPES.Identifier ||
    (parent.type === AST_NODE_TYPES.RestElement && parent.parent === id);
  return isWhole && init !== null ? withoutTypes(init) : undefined;
}

/** The value that `pattern`, at the top of a destructuring, reads from: `it` in `{ a } = it`. */
function topValue(pattern: TSESTree.Node): TSESTree.Expression | undefined {
  const { parent } = pattern;
  if (parent?.type === AST_NODE_TYPES.VariableDeclarator && parent.id === pattern) {
    return parent.init ?? undefined;
  }
  return parent?.type === AST_NODE_TYPES.AssignmentExpression && parent.left === pattern
    ? parent.right
    : undefined;
}

/**
 * Every value that the pattern holding `property` destructures, as written (the callers
 * strip its type wrappers), and whether `property` is a key of that value itself: `it`, a
 * key of it, in `const { skip } = it`, and `it`, not a key of it, in
 * `const { concurrent: { skip } } = it`.
 * Climbing through the patterns that hold it as the value of a property, it meets the default
 * value of each, which the pattern destructures when the property is missing: `{}` and `it` in
 * `const { concurrent: { skip } = {} } = it`, `skip` a key of `{}` alone, and `it` in a
 * parameter's `{ skip } = it`. A pattern is always what an AssignmentPattern assigns, never
 * its default.
 */
export function destructured(property: TSESTree.Property): readonly Destructured[] {
  const own = property.parent;
  const found: Destructured[] = [];
  let pattern: TSESTree.Node = own;
  let { parent } = pattern;
  while (
    parent.type === AST_NODE_TYPES.Property ||
    parent.type === AST_NODE_TYPES.AssignmentPattern
  ) {
    if (parent.type === AST_NODE_TYPES.AssignmentPattern) {
      found.push({ holder: parent.right, isKey: pattern === own });
    }
    pattern = parent.type === AST_NODE_TYPES.Property ? parent.parent : parent;
    ({ parent } = pattern);
  }
  const top = topValue(pattern);
  return top === undefined ? found : [...found, { holder: top, isKey: pattern === own }];
}

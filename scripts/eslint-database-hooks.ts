/**
 * The `database-hook-timeout` rule of the `egoscope` plugin, registered by eslint-plugin.ts
 * and probed in eslint-database-hooks.test.ts. A test inherits the timeout of its suite,
 * and a hook does not: `beforeEach` and `beforeAll` take theirs from their second argument
 * alone, and otherwise stop after ten seconds, which the first build of a test database in
 * a file can pass on a loaded machine (CLAUDE.md, "Database"). So the rule refuses such a
 * hook, known by any name it goes by (vitest-names.ts), when it has no second argument and
 * its callback builds a test database: a call of `createTestDatabase` or
 * `createTestDatabaseAt`, or of a function that holds one, at any depth. The type checker
 * leads from each call to the function itself, and the search enters a function only when
 * the file that declares it names a builder, so that lint never walks the production code
 * that a hook calls.
 *
 * What it does not see:
 *
 * - the value of the second argument, whatever it is;
 * - a builder passed as a value and not called (`retry(createTestDatabase)`), a helper held
 *   under a function type that hides its body, a helper whose own file names neither
 *   builder, and an overloaded helper, whose resolved signature has no body;
 * - a hook read from a test object (`it.beforeEach`), a fixture of `it.extend()`,
 *   `aroundEach` and `aroundAll`;
 * - `afterEach`, `afterAll` and `onTestFinished`: closing a database never starts a PGlite,
 *   so their default timeout stays.
 *
 * It also refuses calls that it need not: a hook that only defines a function which builds
 * a database, without calling it, a function of one's own named `beforeEach` or
 * `beforeAll`, and one that calls a function of one's own named as a builder.
 */
import { ESLintUtils } from '@typescript-eslint/utils';
import ts from 'typescript';

import { vitestNames } from './vitest-names';

const createRule = ESLintUtils.RuleCreator<{ requiresTypeChecking?: boolean }>(
  (name) => `scripts/eslint-database-hooks.ts#${name}`,
);

const HOOKS: ReadonlySet<string> = new Set(['beforeEach', 'beforeAll']);
const BUILDERS: readonly string[] = ['createTestDatabase', 'createTestDatabaseAt'];

/** Says whether `declaration`, of a function, is that of a builder of test databases. */
function isBuilder(declaration: ts.Declaration): boolean {
  const name = ts.getNameOfDeclaration(declaration);
  return name !== undefined && ts.isIdentifier(name) && BUILDERS.includes(name.text);
}

/** Says whether the file of `declaration` names a builder, so that it may call one. */
function isWorthEntering(declaration: ts.Declaration): boolean {
  const { text } = declaration.getSourceFile();
  return BUILDERS.some((builder) => text.includes(builder));
}

/** Says whether `node` holds, at any depth, a call of a function that `isAccepted` accepts. */
function hasCallOf(
  checker: ts.TypeChecker,
  node: ts.Node,
  isAccepted: (declaration: ts.Declaration | undefined) => boolean,
): boolean {
  return (
    (ts.isCallExpression(node) && isAccepted(checker.getResolvedSignature(node)?.declaration)) ||
    ts.forEachChild(node, (child) => hasCallOf(checker, child, isAccepted) || undefined) === true
  );
}

/** Says whether `callback`, that of a hook, builds a test database. */
function isBuildingCallback(checker: ts.TypeChecker, callback: ts.Node): boolean {
  // The functions entered so far, so that two that call each other end.
  const entered = new Set<ts.Declaration>();
  // Says whether the function that `declaration` declares is a builder or calls one.
  const isBuildingFunction = (declaration: ts.Declaration | undefined): boolean => {
    if (declaration === undefined || entered.has(declaration)) {
      return false;
    }
    if (isBuilder(declaration)) {
      return true;
    }
    if (!isWorthEntering(declaration)) {
      return false;
    }
    entered.add(declaration);
    return hasCallOf(checker, declaration, isBuildingFunction);
  };
  // A callback given by its name holds no call: the signatures of its type lead to it.
  return (
    hasCallOf(checker, callback, isBuildingFunction) ||
    checker
      .getTypeAtLocation(callback)
      .getCallSignatures()
      .some((signature) => isBuildingFunction(signature.declaration))
  );
}

/** Requires a timeout of its own on each hook that builds a test database. */
export const databaseHookTimeout = createRule({
  name: 'database-hook-timeout',
  meta: {
    type: 'problem',
    docs: {
      description: 'Require a timeout on each hook that builds a test database.',
      requiresTypeChecking: true,
    },
    messages: {
      timeout:
        'This hook builds a test database without a timeout of its own, so Vitest stops it after ten seconds whatever the timeout of its suite: give it `DATABASE_TEST_TIMEOUT_MS` as its second argument (CLAUDE.md, "Database").',
    },
    schema: [],
  },
  create(context) {
    const services = ESLintUtils.getParserServices(context);
    const checker = services.program.getTypeChecker();
    // The scope of the whole file: a lookup from it finds each name where it is used.
    const scope = context.sourceCode.getScope(context.sourceCode.ast);
    return {
      CallExpression(node): void {
        const [callback, timeout] = node.arguments;
        if (
          callback === undefined ||
          timeout !== undefined ||
          vitestNames(node.callee, scope).every((name) => !HOOKS.has(name))
        ) {
          return;
        }
        if (isBuildingCallback(checker, services.esTreeNodeToTSNodeMap.get(callback))) {
          context.report({ node: node.callee, messageId: 'timeout' });
        }
      },
    };
  },
});

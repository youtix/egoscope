/**
 * The `no-drizzle-instanceof` rule of the `egoscope` plugin, registered by eslint-plugin.ts
 * and probed in eslint-drizzle-classes.test.ts. The production build holds more than one
 * copy of drizzle-orm, while the database that one of them opened stays on `globalThis`, so
 * an object of one copy is no instance of the class of another: `instanceof` then answers
 * no, and a rolled-back transaction escapes as a crash. drizzle-orm's `is` knows a value by
 * its kind, whatever the copy (CLAUDE.md, "Database"). The rule refuses `instanceof` with a
 * class that drizzle-orm declares, which the type checker says, so that every way to name
 * the class counts: any form of import, a constant that holds it, a re-export.
 *
 * eslint.config.ts leaves every test file out of its scope: Vitest loads one copy of
 * drizzle-orm, and the test of the rollback of another copy needs an `instanceof` of this
 * one.
 *
 * What it does not see:
 *
 * - a class of type `any`;
 * - a subclass that the project declares;
 * - other comparisons with a class (`constructor ===`, `isPrototypeOf`).
 */
import { ESLintUtils } from '@typescript-eslint/utils';

const createRule = ESLintUtils.RuleCreator<{ requiresTypeChecking?: boolean }>(
  (name) => `scripts/eslint-drizzle-classes.ts#${name}`,
);

// Where drizzle-orm declares its classes, whatever folder holds the installed package.
const DRIZZLE_ORM = '/node_modules/drizzle-orm/';

/** Refuses `instanceof` with a class of drizzle-orm. */
export const noDrizzleInstanceof = createRule({
  name: 'no-drizzle-instanceof',
  meta: {
    type: 'problem',
    docs: {
      description: 'Refuse instanceof with a class of drizzle-orm.',
      requiresTypeChecking: true,
    },
    messages: {
      instanceof:
        'The production build holds more than one copy of drizzle-orm, and an object of one copy is no instance of the class of another: use `is(value, <class>)` of drizzle-orm. A `DrizzleQueryError` has no kind to compare, so read its `cause` instead (CLAUDE.md, "Database").',
    },
    schema: [],
  },
  create(context) {
    const services = ESLintUtils.getParserServices(context);
    return {
      BinaryExpression(node): void {
        if (node.operator !== 'instanceof') {
          return;
        }
        const declarations = services.getTypeAtLocation(node.right).getSymbol()?.declarations;
        if (
          declarations?.some((declaration) =>
            declaration.getSourceFile().fileName.includes(DRIZZLE_ORM),
          ) === true
        ) {
          context.report({ node, messageId: 'instanceof' });
        }
      },
    };
  },
});

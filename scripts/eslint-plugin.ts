/**
 * The project's own ESLint rules, loaded by eslint.config.ts as the `egoscope`
 * plugin. eslint-plugin.test.ts proves that each of them bites.
 *
 * - `no-coverage-hints`: hints that tell a coverage tool to skip code would take
 *   that code out of the coverage gate without anyone noticing.
 * - `no-tool-pragmas`: comments that switch another tool of the gate off.
 * - `no-skipped-tests`: tests switched off while the suite runs.
 * - `database-hook-timeout`, in eslint-database-hooks.ts: a `beforeEach` or `beforeAll`
 *   that builds a test database without a timeout of its own.
 * - `no-drizzle-instanceof`, in eslint-drizzle-classes.ts: `instanceof` with a class of
 *   drizzle-orm, which answers no for an object of another copy of the package.
 * - `no-local-time`, `no-ambient-time` and `no-default-locale`, in
 *   eslint-time-rules.ts: local time in the pure core, the clock, the machine's
 *   time zone, date parsing and default locales, whose results depend on the
 *   machine, and any import of temporal-polyfill outside the time module.
 * - `no-ad-hoc-format`, in eslint-format-rule.ts: numbers and dates written by
 *   anything but the formatters of the wording and time modules (IHM-13).
 * - `module-order` and `lot-boundary`, in eslint-module-order.ts: an import of a module
 *   that comes later in the allowed order of the module map, and an import of Lot 2
 *   from the code below the lot boundary (module map, section 1.2, rules 3 and 9).
 * - `layer-imports`, in eslint-module-order.ts: an import that the layer table of the
 *   module map refuses a port or the machinery (section 1.1).
 * - `hermetic-test-routes`, in eslint-hermetic-routes.ts: a route under /api/test/
 *   whose handler does not start as /api/test/ping does, waiting for the request,
 *   then answering only in the hermetic mode.
 * - `no-raw-elements`, in eslint-raw-elements.ts: a native element that a component of
 *   `@/lib/ui` replaces, and the import of `next/form`, outside `src/lib/ui/` (CLAUDE.md,
 *   "Design system").
 */
import { AST_NODE_TYPES, AST_TOKEN_TYPES, ASTUtils, ESLintUtils } from '@typescript-eslint/utils';
import ts from 'typescript';

import { databaseHookTimeout } from './eslint-database-hooks';
import { noDrizzleInstanceof } from './eslint-drizzle-classes';
import { noAdHocFormat } from './eslint-format-rule';
import { hermeticTestRoutes } from './eslint-hermetic-routes';
import { layerImports, lotBoundary, moduleOrder } from './eslint-module-order';
import { noRawElements } from './eslint-raw-elements';
import { noAmbientTime, noDefaultLocale, noLocalTime } from './eslint-time-rules';
import { destructured, withoutTypes } from './vitest-holders';
import { contextPart, vitestNames } from './vitest-names';

import type { ArgumentPart } from './vitest-names';
import type {
  ParserServicesWithTypeInformation,
  TSESLint,
  TSESTree,
} from '@typescript-eslint/utils';
import type { ESLint } from 'eslint';

const createRule = ESLintUtils.RuleCreator<{ requiresTypeChecking?: boolean }>(
  (name) => `scripts/eslint-plugin.ts#${name}`,
);

// The coverage hints of V8 and c8, Istanbul and Node's test runner. (These comments
// name them without spelling a hint, which this very rule would refuse.)
//
// ast-v8-to-istanbul, behind @vitest/coverage-v8, reads them with three expressions:
// the hints with if, else, next or file in comments, and those with start or stop
// on any line of a covered file, strings included. All three begin with this core,
// with no anchor or word boundary in front, so the rule refuses whatever the
// remapper honours; eslint-plugin.test.ts compares it with the remapper's source.
// The rule also ignores case, which the remapper does not.
/** The expression that every coverage hint of ast-v8-to-istanbul begins with. */
export const REMAPPER_HINT = /(?:istanbul|[cv]8|node:coverage)\s+ignore/iu;
// Node's own test runner also reads its disable and enable comments, with the same prefix.
const NODE_RUNNER_HINT = /node:coverage/iu;

const isCoverageHint = (text: string): boolean =>
  REMAPPER_HINT.test(text) || NODE_RUNNER_HINT.test(text);

// Comments that the gate's other tools obey: Prettier skips the next node,
// Stryker stops mutating, and knip never reports an export tagged this way.
const TOOL_PRAGMAS = [
  { pattern: /\bprettier-ignore\b/iu, messageId: 'prettier' },
  { pattern: /\bStryker\s+(?:disable|restore)\b/iu, messageId: 'stryker' },
  { pattern: /(?:^|\s)@(?:public|beta|alias|internal)\b/u, messageId: 'knip' },
] as const;

// The one Stryker comment allowed, where the rule's `equivalentMutants` option is on
// (the non-test files of the pure core): it spares the next line from the named
// mutators, for a mutant that no test can tell from the code, with the reason why.
// Stryker reads mutator names in any letter case, and `all` names every mutator, so
// `All` or `ALL` is refused too.
const EQUIVALENT_MUTANT =
  /^Stryker disable next-line (?<mutators>[A-Z][A-Za-z]*(?:,\s*[A-Z][A-Za-z]*)*): (?<reason>.+)$/u;
const EVERY_MUTATOR = 'all';
const MIN_REASON_LENGTH = 20;

/** Says whether `comment` is the one allowed form for an equivalent mutant. */
function isEquivalentMutant(comment: TSESTree.Comment): boolean {
  const groups = EQUIVALENT_MUTANT.exec(comment.value.trim())?.groups;
  const mutators = (groups?.['mutators'] ?? '').split(',').map((name) => name.trim().toLowerCase());
  const reason = groups?.['reason'] ?? '';
  return (
    comment.type === AST_TOKEN_TYPES.Line &&
    !mutators.includes(EVERY_MUTATOR) &&
    reason.trim().length >= MIN_REASON_LENGTH
  );
}

// The members of Vitest's own objects that skip a test, run it only under a
// condition, or turn its failure into a pass, whatever name an object goes by
// (vitest-names.ts), such as a test made by `it.extend()`. Vitest carries each of
// them along the rest of a chain, so every member counts, wherever it stands in the
// chain, whether or not it is called there and however it is read (`it['fails']`, a
// destructured `const { skip } = it`): `it.fails.each([1])` as much as
// `it.concurrent.fails`. A read counts unless TypeScript knows that its value is none
// of Vitest's, as for `test.skip` in `rows.filter((test) => !test.skip)` on rows of
// one's own: a test that a helper function builds keeps Vitest's type, and a value of
// type `any` may be anything. The Vitest plugin's own rules refuse the skip, only and
// to-do modifiers too.
const SKIPPING_MEMBERS: ReadonlySet<string> = new Set(['skip', 'skipIf', 'runIf', 'fails']);
// The options of a test or a suite that do the same, whatever their value:
// `it('…', { skip: false }, fn)`. The `allowOnly: false` of vitest.config.ts refuses
// `only`, as it refuses `.only`.
const SKIPPING_OPTIONS: ReadonlySet<string> = new Set(['skip', 'todo', 'fails']);
const VITEST_OBJECTS: ReadonlySet<string> = new Set(['it', 'test', 'describe', 'suite', 'bench']);
// The calls whose callback receives the test context, whose skip() skips the test, as
// a fixture of `it.extend()` does (vitest-names.ts).
const CONTEXT_OWNERS: ReadonlySet<string> = new Set([
  ...VITEST_OBJECTS,
  'beforeEach',
  'afterEach',
  'aroundEach',
]);
// Where Vitest's types are declared, whatever folder holds the installed package.
const VITEST_TYPES = /\/node_modules\/(?:@vitest|vitest)\//u;

/** Says whether `names` holds the name of one of Vitest's objects. */
const hasVitestName = (names: readonly string[]): boolean =>
  names.some((name) => VITEST_OBJECTS.has(name));

/** Says whether one of the declarations of `symbol` is among Vitest's types. */
const isVitestSymbol = (symbol: ts.Symbol | undefined): boolean =>
  symbol?.declarations?.some((declaration) =>
    VITEST_TYPES.test(declaration.getSourceFile().fileName),
  ) ?? false;

/**
 * Says whether the value of `node` may be one of Vitest's: unless its type, or the
 * constraint of its generic type, is neither `any` nor `unknown` and has no part (itself,
 * a member of its union or intersection) that Vitest's types declare.
 */
function canBeVitest(services: ParserServicesWithTypeInformation, node: TSESTree.Node): boolean {
  const checker = services.program.getTypeChecker();
  const declared = services.getTypeAtLocation(node);
  const type = checker.getBaseConstraintOfType(declared) ?? declared;
  const parts = type.isUnionOrIntersection() ? [type, ...type.types] : [type];
  return parts.some(
    (part) =>
      (part.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) !== 0 ||
      isVitestSymbol(part.aliasSymbol) ||
      isVitestSymbol(part.getSymbol()),
  );
}

/** Reports each comment whose text `isMatch` accepts, and returns the lines they cover. */
function reportComments(
  sourceCode: Readonly<TSESLint.SourceCode>,
  isMatch: (text: string) => boolean,
  report: (comment: TSESTree.Comment) => void,
): ReadonlySet<number> {
  const lines = new Set<number>();
  for (const comment of sourceCode.getAllComments()) {
    if (!isMatch(comment.value)) {
      continue;
    }
    report(comment);
    for (let line = comment.loc.start.line; line <= comment.loc.end.line; line += 1) {
      lines.add(line);
    }
  }
  return lines;
}

/** Reports each line that holds a coverage hint, except the lines in `skipped`. */
function reportHintLines(
  sourceCode: Readonly<TSESLint.SourceCode>,
  skipped: ReadonlySet<number>,
  report: (loc: TSESTree.SourceLocation) => void,
): void {
  for (const [index, text] of sourceCode.lines.entries()) {
    const line = index + 1;
    if (skipped.has(line) || !isCoverageHint(text)) {
      continue;
    }
    report({ start: { line, column: 0 }, end: { line, column: text.length } });
  }
}

const noCoverageHints = createRule<[{ text: boolean }], 'hint' | 'text'>({
  name: 'no-coverage-hints',
  meta: {
    type: 'problem',
    docs: { description: 'Forbid coverage ignore hints, which hide code from the coverage gate.' },
    messages: {
      hint: 'Coverage ignore hints are forbidden: coverage counts every line, so test this code instead.',
      text: 'The coverage remapper reads every line of a covered file, so this text works as a coverage ignore hint: reword it.',
    },
    schema: [
      {
        type: 'object',
        properties: { text: { type: 'boolean' } },
        additionalProperties: false,
      },
    ],
    defaultOptions: [{ text: false }],
  },
  create(context, [{ text }]) {
    return {
      Program(): void {
        const reported = reportComments(context.sourceCode, isCoverageHint, (comment) => {
          context.report({ loc: comment.loc, messageId: 'hint' });
        });
        if (text) {
          reportHintLines(context.sourceCode, reported, (loc) => {
            context.report({ loc, messageId: 'text' });
          });
        }
      },
    };
  },
});

const noToolPragmas = createRule<[{ equivalentMutants: boolean }], 'prettier' | 'stryker' | 'knip'>(
  {
    name: 'no-tool-pragmas',
    meta: {
      type: 'problem',
      docs: { description: 'Forbid comments that switch another tool of the gate off.' },
      messages: {
        prettier:
          '`prettier-ignore` switches Prettier off for the next node: let Prettier format it.',
        stryker:
          'Stryker comments switch mutation testing off: test the code until its mutants die. The one exception, for an equivalent mutant in the non-test files of the pure core, is `// Stryker disable next-line <Mutator>: <reason of 20 characters or more>`, which names each mutator, never `all` (CLAUDE.md).',
        knip: 'knip never reports an export tagged `@public`, `@beta`, `@alias` or `@internal`: use the export, or delete it.',
      },
      schema: [
        {
          type: 'object',
          properties: { equivalentMutants: { type: 'boolean' } },
          additionalProperties: false,
        },
      ],
      defaultOptions: [{ equivalentMutants: false }],
    },
    create(context, [{ equivalentMutants }]) {
      return {
        Program(): void {
          for (const { pattern, messageId } of TOOL_PRAGMAS) {
            const isMatch = (text: string): boolean => pattern.test(text);
            reportComments(context.sourceCode, isMatch, (comment) => {
              const isAllowed =
                messageId === 'stryker' && equivalentMutants && isEquivalentMutant(comment);
              if (!isAllowed) {
                context.report({ loc: comment.loc, messageId });
              }
            });
          }
        },
      };
    },
  },
);

/**
 * Says whether `node`, under any type assertion, is a name that holds `part` of the test
 * context (vitest-names.ts): the whole of it (`context`, also after `const current = context`
 * or `const { ...rest } = context`) or its skip (`({ skip }) => …`), but not a fixture.
 */
function isContextName(
  node: TSESTree.Expression,
  part: ArgumentPart,
  scope: TSESLint.Scope.Scope,
): boolean {
  const name = withoutTypes(node);
  return (
    name.type === AST_NODE_TYPES.Identifier && contextPart(name, scope, CONTEXT_OWNERS) === part
  );
}

/**
 * The skipping options that `call` gives a test or a suite, with their names, in the
 * object of options that comes after its name: `skip` in `it('…', { skip: true }, fn)`.
 * As for a skipping member, a call counts unless TypeScript knows that its callee is none
 * of Vitest's, as for `test.run('first', { skip: false })` on an object of one's own.
 */
function skippingOptions(
  call: TSESTree.CallExpression,
  scope: TSESLint.Scope.Scope,
  services: ParserServicesWithTypeInformation,
): readonly (readonly [TSESTree.Property, string])[] {
  const options = call.arguments[1];
  if (
    options?.type !== AST_NODE_TYPES.ObjectExpression ||
    !hasVitestName(vitestNames(call.callee, scope)) ||
    !canBeVitest(services, call.callee)
  ) {
    return [];
  }
  return options.properties.flatMap((option) => {
    if (option.type !== AST_NODE_TYPES.Property) {
      return [];
    }
    const name = ASTUtils.getPropertyName(option, scope);
    return name !== null && SKIPPING_OPTIONS.has(name) ? [[option, name] as const] : [];
  });
}

// Lint refuses the forms of a skip that it knows; a test can reach its context's
// `skip` in endless others, such as `Reflect.get(context, 'skip')()`, a computed key
// held in a variable, a spread copy of the context or a `skip` passed on as a value.
// The run-time guard, scripts/vitest-skip-guard.ts, fails a run of the unit suite in
// which any form skipped a test. This rule keeps every refusal it has.
const noSkippedTests = createRule({
  name: 'no-skipped-tests',
  meta: {
    type: 'problem',
    docs: {
      description: 'Forbid tests that are switched off while the suite runs.',
      requiresTypeChecking: true,
    },
    messages: {
      skip: '`{{name}}` switches a test off, or turns its failure into a pass: a test runs and passes, or it is deleted.',
    },
    schema: [],
  },
  create(context) {
    const services = ESLintUtils.getParserServices(context);
    // The scope of the whole file: a lookup from it finds each name where it is used.
    const scope = context.sourceCode.getScope(context.sourceCode.ast);
    const report = (node: TSESTree.Node, name: string): void => {
      context.report({ node, messageId: 'skip', data: { name } });
    };
    // The skipping member that `node` names, read from `holder`, which the member reads
    // or the pattern destructures, if `holder` may be a Vitest object.
    const skippingMember = (
      node: TSESTree.MemberExpression | TSESTree.Property,
      holder: TSESTree.Node,
      value: TSESTree.Node,
    ): string | undefined => {
      const name = ASTUtils.getPropertyName(node, scope);
      return name !== null &&
        SKIPPING_MEMBERS.has(name) &&
        hasVitestName(vitestNames(holder, scope)) &&
        canBeVitest(services, value)
        ? name
        : undefined;
    };
    return {
      CallExpression(node): void {
        if (isContextName(node.callee, 'skip', scope)) {
          report(node.callee, 'skip');
        }
        for (const [option, name] of skippingOptions(node, scope, services)) {
          report(option, name);
        }
      },
      // Each member of a chain is visited on its own, so each is reported once, and so is
      // the skip of the whole test context, whether it is called there or not.
      MemberExpression(node): void {
        const isSkip =
          ASTUtils.getPropertyName(node, scope) === 'skip' &&
          isContextName(node.object, 'whole', scope);
        const name = skippingMember(node, node.object, node) ?? (isSkip ? 'skip' : undefined);
        if (name !== undefined) {
          report(node, name);
        }
      },
      // A skipping member of a Vitest object, at any depth of the pattern, and the `skip`
      // key of the pattern itself when its value is the whole test context, read from the
      // value at the top of the pattern or from a default value on the way.
      'ObjectPattern > Property'(node: TSESTree.Property): void {
        // The name bound, without its default value: `pending` in `{ skip: pending = noop }`.
        const bound =
          node.value.type === AST_NODE_TYPES.AssignmentPattern ? node.value.left : node.value;
        const isSkip = (holder: TSESTree.Expression, isKey: boolean): boolean =>
          isKey &&
          ASTUtils.getPropertyName(node, scope) === 'skip' &&
          isContextName(holder, 'whole', scope);
        const name = destructured(node)
          .map(
            ({ holder, isKey }) =>
              skippingMember(node, holder, bound) ?? (isSkip(holder, isKey) ? 'skip' : undefined),
          )
          .find((found) => found !== undefined);
        if (name !== undefined) {
          report(node, name);
        }
      },
    };
  },
});

const rules = {
  'database-hook-timeout': databaseHookTimeout,
  'hermetic-test-routes': hermeticTestRoutes,
  'layer-imports': layerImports,
  'lot-boundary': lotBoundary,
  'module-order': moduleOrder,
  'no-ad-hoc-format': noAdHocFormat,
  'no-ambient-time': noAmbientTime,
  'no-coverage-hints': noCoverageHints,
  'no-default-locale': noDefaultLocale,
  'no-drizzle-instanceof': noDrizzleInstanceof,
  'no-local-time': noLocalTime,
  'no-raw-elements': noRawElements,
  'no-skipped-tests': noSkippedTests,
  'no-tool-pragmas': noToolPragmas,
};

/** The `egoscope` ESLint plugin. */
export const egoscopePlugin: ESLint.Plugin = {
  meta: { name: 'egoscope' },
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- typescript-eslint's RuleModule is an ESLint rule; only the two libraries' context typings differ.
  rules: rules as unknown as ESLint.Plugin['rules'],
};

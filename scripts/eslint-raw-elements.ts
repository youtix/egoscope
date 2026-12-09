/**
 * The `no-raw-elements` rule of the `egoscope` plugin, registered by eslint-plugin.ts and
 * probed in eslint-raw-elements.test.ts. A screen is built from `@/lib/ui` (decision record
 * 0029, CLAUDE.md "Design system"): the components of that module are the only place that
 * writes the native elements they replace, so eslint.config.ts applies the rule to the
 * `.tsx` files of `src/` outside `src/lib/ui/`. It reads each JSX element whose name is a
 * plain lowercase identifier of the table below, and the import of `next/form`, which the
 * filter form of `@/lib/ui` wraps. A component with a capitalized name and any other
 * element pass.
 */
import { AST_NODE_TYPES, ESLintUtils } from '@typescript-eslint/utils';

const createRule = ESLintUtils.RuleCreator<{ requiresTypeChecking?: boolean }>(
  (name) => `scripts/eslint-raw-elements.ts#${name}`,
);

/** The native elements that `@/lib/ui` replaces, each with the components that replace it. */
const REPLACEMENTS: ReadonlyMap<string, string> = new Map([
  ['button', '`Button`, `CopyButton` or `ShareButton`, or `LinkButton` for a link'],
  ['input', '`TextInput`, `PasswordInput`, `DateInput`, `Checkbox`, `RadioGroup` or `Switch`'],
  ['select', '`Select`'],
  ['textarea', '`Textarea` or `PasteArea`'],
  ['dialog', '`Dialog` or `ConfirmDialog`'],
  ['form', '`Form`, with its `FormField`s, or `FilterForm` for a filter'],
  ['details', '`Disclosure`'],
  ['summary', '`Disclosure`'],
]);

const NEXT_FORM = 'next/form';

/** Refuses the native elements that `@/lib/ui` replaces, outside `@/lib/ui`. */
export const noRawElements = createRule({
  name: 'no-raw-elements',
  meta: {
    type: 'problem',
    docs: {
      description:
        'Refuse the native elements that a component of @/lib/ui replaces, and the import of next/form, outside src/lib/ui.',
    },
    messages: {
      element:
        'A screen is built from `@/lib/ui`, so write {{components}} in place of `<{{element}}>` (CLAUDE.md, "Design system").',
      nextForm:
        'A screen is built from `@/lib/ui`, so build a filter on `FilterForm` of `@/lib/ui`, not on `next/form` (CLAUDE.md, "Design system").',
    },
    schema: [],
  },
  create(context) {
    return {
      JSXOpeningElement(node): void {
        if (node.name.type !== AST_NODE_TYPES.JSXIdentifier) {
          return;
        }
        const element = node.name.name;
        const components = REPLACEMENTS.get(element);
        if (components !== undefined) {
          context.report({ node, messageId: 'element', data: { element, components } });
        }
      },
      ImportDeclaration(node): void {
        if (node.source.value === NEXT_FORM) {
          context.report({ node, messageId: 'nextForm' });
        }
      },
    };
  },
});

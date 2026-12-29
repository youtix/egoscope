// The names under which the fields of the name variants send their values, the reading of
// those values from a form's data and the errors of the refused texts, which the Server
// Actions of the player forms share with the fields. A plain module: a server module that
// imported these names from a client component would get a client reference, not the values.

import { z } from 'zod';

import { sentence } from '@/lib/wording';

import type { NameVariantKind, NewNameVariant, VariantProblem } from '@/lib/players';
import type { FieldErrors } from '@/lib/ui';

/** The three fields of one name variant. */
export type VariantPart = 'kind' | 'text' | 'ambiguous';

/** One variant row, under a key that stays with it while rows are added and removed. */
export type VariantRow = Readonly<{ key: number; variant: NewNameVariant }>;

/** The variant that a new row starts with: a spelling, blank and not ambiguous (JOU-08, JOU-09). */
export const NEW_VARIANT: NewNameVariant = { kind: 'spelling', text: '', isAmbiguous: false };

/** The kinds of a name variant, in the order of glossary section 4.1 (JOU-08). */
export const VARIANT_KINDS = ['spelling', 'nickname'] as const satisfies readonly NameVariantKind[];

/** The name of the field `part` of the variant at `index` of the form, from 0 (JOU-08, JOU-09). */
export function variantField(index: number, part: VariantPart): string {
  return `variant-${String(index)}-${part}`;
}

const variant = z.object({
  kind: z.enum(VARIANT_KINDS),
  text: z.string(),
  // A checkbox sends "on" when checked, and nothing otherwise.
  isAmbiguous: z.union([z.literal('on'), z.null()]).transform((value) => value !== null),
});

/**
 * The variants that `formData` holds, in the order of their positions, each text as typed,
 * or undefined for one that no form sends (JOU-08, JOU-09).
 */
export function variantsOf(formData: FormData): readonly NewNameVariant[] | undefined {
  const variants: NewNameVariant[] = [];
  for (let index = 0; formData.has(variantField(index, 'text')); index += 1) {
    const parsed = variant.safeParse({
      kind: formData.get(variantField(index, 'kind')),
      text: formData.get(variantField(index, 'text')),
      isAmbiguous: formData.get(variantField(index, 'ambiguous')),
    });
    if (!parsed.success) {
      return undefined;
    }
    variants.push(parsed.data);
  }
  return variants;
}

/** The errors of the refused variants, each under the name of its text field (JOU-09, CL-JOU-13). */
export function variantErrors(problems: readonly VariantProblem[]): FieldErrors {
  return Object.fromEntries(
    problems.map(({ index, problem }): [string, string] => [
      variantField(index, 'text'),
      sentence(problem === 'required' ? 'players.variantRequired' : 'players.variantDuplicate'),
    ]),
  );
}

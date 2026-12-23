// The fields of the merge screen's forms, the search parameters of its address and what its
// Server Actions answer, which the forms (client components), the page and the actions share.

/** The field of the surviving type, whose value is the type's identifier. */
export const SURVIVOR_FIELD = 'survivor';

// What starts the name of the box of a type to merge, which its identifier, a slug, ends.
const TYPE_FIELD_PREFIX = 'merge-type-';

/** The field of the question whether the merged sheet covers at least the union of the sheets (TAX-27, CL-TAX-08). */
export const COVERS_UNION_FIELD = 'covers-union';

/** The field of the question whether the merged sheet covers more than the sheets did (TAX-24, CL-TAX-08). */
export const COVERS_MORE_FIELD = 'covers-more';

/** The search parameter of a chosen type in the address of a choice, once per type. */
export const TYPE_PARAMETER = 'type';

/** The search parameter of the surviving type in the address of a choice, given once. */
export const SURVIVOR_PARAMETER = 'survivor';

/** A choice of types to merge, as a form or an address gives it: the identifiers, and the surviving type's. */
export type MergeChoice = Readonly<{
  typeIds: readonly string[];
  survivor: string | undefined;
}>;

/** What the action of the choice answers a refused choice with: the sentence of its summary. */
export type ChoiceState = Readonly<{ message: string | undefined }>;

/** The name of the box of the type `typeId` among the types to merge (TAX-27). */
export const typeFieldName = (typeId: string): string => `${TYPE_FIELD_PREFIX}${typeId}`;

/**
 * The choice that the form `formData` sends (TAX-27): the type of each box it holds, in the
 * order of the form, since a box is sent only when ticked, and the surviving type, if one is
 * chosen. A forged post may name anything: `checkChoice` judges it on the database.
 */
export function choiceFromForm(formData: FormData): MergeChoice {
  const typeIds = [...formData.keys()]
    .filter((name) => name.startsWith(TYPE_FIELD_PREFIX))
    .map((name) => name.slice(TYPE_FIELD_PREFIX.length));
  const survivor = formData.get(SURVIVOR_FIELD);
  return { typeIds, survivor: typeof survivor === 'string' ? survivor : undefined };
}

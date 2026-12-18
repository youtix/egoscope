// The fields that the forms of the exploration screen write and its Server Actions read,
// and the shape of what the screen carries from one step to the next (IHM-31, TAX-16,
// TAX-17): a plain module of the route, which the client forms and actions.ts both import.
import { z } from 'zod';

import type { CopiedElement, ElementPick } from '@/lib/taxonomy';

/** The names of the fields of the mode form and of the response form. */
export const FIELD = {
  mode: 'mode',
  aim: 'aim',
  idea: 'idea',
  text: 'text',
} as const;

/** The value of the aim when the owner deepens an idea of his own: no type identifier is empty. */
export const IDEA_AIM = '';

/** The elements of a proposed type that a targeted proposal may take over, in the order of its sheet. */
export const COPIED_ELEMENTS: readonly CopiedElement[] = [
  'name',
  'definition',
  'inclusionCriteria',
  'exclusionCriteria',
  'datingRule',
  'knownInAdvance',
  'genericExample',
  'documentationDifficulty',
  'illustrationSources',
];

/** The box that ticks the proposed type at the 1-based `position`. */
export const tickField = (position: number): string => `tick-${String(position)}`;

/** The box that copies `element` of the proposed type at `position` into the targeted proposal. */
export const pickField = (position: number, element: CopiedElement): string =>
  `pick-${String(position)}-${element}`;

/**
 * The choice of the mode form (TAX-16): general, or targeted on a proposal or on an idea; a
 * field that the form did not send reads as general mode, an idea of his own and no text.
 */
export const PROMPT_FORM = z.object({
  mode: z.enum(['general', 'targeted']).catch('general'),
  aim: z.string().catch(IDEA_AIM),
  idea: z.string().catch(''),
});

// The name of a box that ticks a type, and of one that picks an element of a type.
const TICK_NAME = /^tick-(?<position>[1-9]\d*)$/u;
const PICK_NAME = /^pick-(?<position>[1-9]\d*)-(?<element>[A-Za-z]+)$/u;

const isCopiedElement = (element: string | undefined): element is CopiedElement =>
  COPIED_ELEMENTS.some((copied) => copied === element);

/** The names of the boxes that the form sent ticked, to tick them again with a refusal. */
export function ticksAndPicks(formData: FormData): readonly string[] {
  return [...formData.keys()].filter((name) => TICK_NAME.test(name) || PICK_NAME.test(name));
}

/** The 1-based positions of the proposed types that the form ticks, in the order of the form. */
export function tickedPositions(formData: FormData): readonly number[] {
  return [...formData.keys()]
    .map((name) => TICK_NAME.exec(name)?.groups?.['position'])
    .filter((position) => position !== undefined)
    .map(Number);
}

/** The elements that the form picks for the targeted proposal, each with the position of its type. */
export function pickedElements(formData: FormData): readonly ElementPick[] {
  return [...formData.keys()]
    .map((name) => PICK_NAME.exec(name)?.groups ?? {})
    .map(({ element, position }) => ({ element, position: Number(position) }))
    .filter((pick): pick is ElementPick => isCopiedElement(pick.element));
}

/**
 * A draft that a device names at its contact: the import draft of a request or the
 * exploration draft of a screen, since a device sends the targets of all its copies
 * whichever screen makes the contact (IHM-42, CL-DSN-17).
 */
export const DRAFT_TARGET = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('research_result'), requestId: z.number().int().positive() }),
  z.object({ kind: z.literal('exploration_response'), eventTypeId: z.string().min(1).nullable() }),
]);

/** A device copy sent to the server: its target, its text, its instant and the counter it knew (CL-DSN-22). */
export const DRAFT_UPLOAD = z.object({
  target: DRAFT_TARGET,
  text: z.string(),
  updatedAt: z.number().int().nonnegative(),
  knownWithdrawnEventCount: z.number().int().nonnegative().nullable(),
});

/**
 * What the response form carried from its last answer, which the device sends back with
 * the next submission: the targeted proposal, null on the general screen, and, once a
 * preview is shown, the digest of the text it previewed and the version of the targeted
 * proposal that it showed (CL-IHM-18).
 */
export const CARRIED_STEP = z.object({
  target: z.string().min(1).nullable(),
  previewed: z
    .object({ digest: z.string(), expectedVersion: z.number().int().nullable() })
    .nullable(),
});

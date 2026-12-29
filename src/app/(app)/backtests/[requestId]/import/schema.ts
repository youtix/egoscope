// The reading of the form of an import preview (IMP-07, IMP-08, IMP-11, IMP-23 to IMP-26,
// IMP-28, IMP-37): the owner's decisions, as the check takes them, and his confirmations,
// apart. A form that the preview cannot have sent is refused whole, so that no save rests
// on a guess; the action that refuses it writes the sentence.

import { z } from 'zod';

import { err, ok } from '@/lib/result';

import { readPreviewField } from './preview-fields';

import type { PreviewField } from './preview-fields';
import type { CheckDecisions } from '@/lib/imports';
import type { Result } from '@/lib/result';

// What starts the value of a split choice that takes a resulting type, before its identifier.
const TYPE_PREFIX = 'type:';

const position = z.number();
const playerEventId = z.number();
const ticked = z.literal('on');
const resultingType = z
  .string()
  .startsWith(TYPE_PREFIX)
  .min(TYPE_PREFIX.length + 1)
  .transform((value) => ({ typeId: value.slice(TYPE_PREFIX.length) }));
const splitChoice = z.union([z.literal('ignore'), resultingType]);

// A field of the form with the value it sent, whose list its kind decides. The numbers come
// from the name, which `readPreviewField` has judged.
const SENT_FIELD = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('mode'), value: z.enum(['addition', 'replacement']) }),
  z.object({
    kind: z.literal('split_choice'),
    position,
    value: splitChoice,
  }),
  z.object({
    kind: z.literal('answer'),
    position,
    playerEventId,
    value: z.enum(['same_fact', 'distinct_facts']),
  }),
  z.object({ kind: z.literal('keep_as_distinct'), position, playerEventId, value: ticked }),
  z.object({ kind: z.literal('declined'), position, value: ticked }),
  z.object({
    kind: z.literal('verdict'),
    position,
    sourcePosition: z.number(),
    value: z.enum(['consistent', 'inconsistent', 'inaccessible']),
  }),
  z.object({
    kind: z.literal('confirmation'),
    confirmation: z.enum(['partial_import', 'canceled_request', 'attachment']),
    value: ticked,
  }),
]);

type SentField = z.infer<typeof SENT_FIELD>;
type SentOf<Kind extends SentField['kind']> = Extract<SentField, Readonly<{ kind: Kind }>>;

/** What the form of a preview says: the decisions of the check, and the save's confirmations. */
type PreviewForm = Readonly<{
  decisions: CheckDecisions;
  confirmed: Readonly<{ partialImport: boolean; canceledRequest: boolean; attachment: boolean }>;
}>;

// A known field of the form, with the value it sent, not judged yet.
type KnownField = PreviewField & Readonly<{ value: FormDataEntryValue }>;

/**
 * The known fields of the form with their values, or undefined when one comes twice. A name
 * that the preview does not write is left out.
 */
function knownFields(formData: FormData): readonly KnownField[] | undefined {
  const known = new Map<string, KnownField>();
  for (const [name, value] of formData) {
    const field = readPreviewField(name);
    if (field === undefined) {
      continue;
    }
    if (known.has(name)) {
      return undefined;
    }
    known.set(name, { ...field, value });
  }
  return [...known.values()];
}

/** The fields of one kind, in the order of the form. */
function ofKind<Kind extends SentField['kind']>(
  fields: readonly SentField[],
  kind: Kind,
): readonly SentOf<Kind>[] {
  return fields.filter((field): field is SentOf<Kind> => field.kind === kind);
}

/** Orders by position in the result. */
function byPosition(
  left: Readonly<{ position: number }>,
  right: Readonly<{ position: number }>,
): number {
  return left.position - right.position;
}

/**
 * The answers on saved events, by position then by saved event. The check takes the first
 * answer of a pair: the one on a possible duplicate comes before "Distinct events", since
 * the sort keeps the order of equals (IMP-25, IMP-26).
 */
function answersOf(fields: readonly SentField[]): CheckDecisions['answers'] {
  const given = ofKind(fields, 'answer').map((field) => ({
    position: field.position,
    playerEventId: field.playerEventId,
    answer: field.value,
  }));
  const kept = ofKind(fields, 'keep_as_distinct').map((field) => ({
    position: field.position,
    playerEventId: field.playerEventId,
    answer: 'keep_as_distinct' as const,
  }));
  return [...given, ...kept].toSorted((left, right) =>
    left.position === right.position
      ? left.playerEventId - right.playerEventId
      : byPosition(left, right),
  );
}

/** The decisions of the check that the fields carry, each list in one order whatever the form's. */
function decisionsOf(fields: readonly SentField[]): CheckDecisions {
  return {
    mode: ofKind(fields, 'mode')[0]?.value,
    splitChoices: ofKind(fields, 'split_choice')
      .map((field) => ({ position: field.position, choice: field.value }))
      .toSorted(byPosition),
    answers: answersOf(fields),
    declined: ofKind(fields, 'declined')
      .toSorted(byPosition)
      .map((field) => field.position),
    verdicts: ofKind(fields, 'verdict')
      .map((field) => ({
        position: field.position,
        sourcePosition: field.sourcePosition,
        verdict: field.value,
      }))
      .toSorted((left, right) =>
        left.position === right.position
          ? left.sourcePosition - right.sourcePosition
          : byPosition(left, right),
      ),
  };
}

/**
 * The form of a preview: the owner's decisions, as `check` takes them (IMP-11, IMP-23,
 * IMP-25, IMP-26, IMP-28, IMP-37), and the confirmations of the save, each true only for
 * its ticked box (IMP-07, IMP-08, IMP-24). An empty value is no decision, and a name that
 * the preview does not write is left out. A value outside its list, a file in the place of
 * a text and a field sent twice refuse the whole form.
 */
export function readPreviewForm(formData: FormData): Result<PreviewForm, 'malformed_form'> {
  const known = knownFields(formData);
  if (known === undefined) {
    return err('malformed_form');
  }
  const sent = z.array(SENT_FIELD).safeParse(known.filter(({ value }) => value !== ''));
  if (!sent.success) {
    return err('malformed_form');
  }
  const confirmed = new Set(ofKind(sent.data, 'confirmation').map((field) => field.confirmation));
  return ok({
    decisions: decisionsOf(sent.data),
    confirmed: {
      partialImport: confirmed.has('partial_import'),
      canceledRequest: confirmed.has('canceled_request'),
      attachment: confirmed.has('attachment'),
    },
  });
}

// The names of the fields of the form of an import preview, and the inverse that tells what
// a name stands for (IMP-11, IMP-23 to IMP-26, IMP-28, IMP-37): a plain module, which the
// browser that writes the form and the server that reads it both load.

import type { Confirmation } from '@/lib/imports';

// What separates the start of a name from its numbers, and the numbers from each other.
const SEPARATOR = ':';

/**
 * What a field of the form stands for: the mode; a decision on the event at `position` in
 * the result, on its saved event `playerEventId` or on its source at `sourcePosition`; or a
 * confirmation of the save, which is no decision. The replacement has no field: a dialog
 * confirms it.
 */
export type PreviewField =
  | Readonly<{ kind: 'mode' }>
  | Readonly<{ kind: 'split_choice' | 'declined'; position: number }>
  | Readonly<{ kind: 'answer' | 'keep_as_distinct'; position: number; playerEventId: number }>
  | Readonly<{ kind: 'verdict'; position: number; sourcePosition: number }>
  | Readonly<{ kind: 'confirmation'; confirmation: Exclude<Confirmation, 'replacement'> }>;

/** The name that starts with `start` and carries `numbers`. */
function nameOf(start: string, ...numbers: readonly number[]): string {
  return [start, ...numbers].join(SEPARATOR);
}

/**
 * The name of each field of the form of a preview: the mode (IMP-28), the choice for an
 * event of a split type (IMP-11, TAX-30), the answer on a possible duplicate (IMP-25), the
 * box "Distinct events" of a duplicate (IMP-26), the box "Don't record — sensitive data"
 * (IMP-37), the verdict on a drawn source (IMP-23) and the boxes that confirm the save
 * (IMP-07, IMP-08, IMP-24). Positions count from 1.
 */
export const PREVIEW_FIELDS = {
  mode: 'mode',
  splitChoice: (position: number): string => nameOf('split-choice', position),
  answer: (position: number, playerEventId: number): string =>
    nameOf('answer', position, playerEventId),
  keepAsDistinct: (position: number, playerEventId: number): string =>
    nameOf('keep-as-distinct', position, playerEventId),
  declined: (position: number): string => nameOf('declined', position),
  verdict: (position: number, sourcePosition: number): string =>
    nameOf('verdict', position, sourcePosition),
  partialImport: 'partial-import',
  canceledRequest: 'canceled-request',
  attachment: 'attachment',
} as const;

/** The number that `text` reads as, or undefined when it is no positive integer held exactly. */
function numberOf(text: string): number | undefined {
  const number = Number(text);
  return number > 0 && Number.isSafeInteger(number) ? number : undefined;
}

/** The field without a number that `name` names. */
function plainField(name: string): PreviewField | undefined {
  switch (name) {
    case PREVIEW_FIELDS.mode: {
      return { kind: 'mode' };
    }
    case PREVIEW_FIELDS.partialImport: {
      return { kind: 'confirmation', confirmation: 'partial_import' };
    }
    case PREVIEW_FIELDS.canceledRequest: {
      return { kind: 'confirmation', confirmation: 'canceled_request' };
    }
    case PREVIEW_FIELDS.attachment: {
      return { kind: 'confirmation', confirmation: 'attachment' };
    }
    default: {
      return undefined;
    }
  }
}

/** The field of the event at `position` that `name` names. */
function eventField(name: string, position: number): PreviewField | undefined {
  switch (name) {
    case PREVIEW_FIELDS.splitChoice(position): {
      return { kind: 'split_choice', position };
    }
    case PREVIEW_FIELDS.declined(position): {
      return { kind: 'declined', position };
    }
    default: {
      return undefined;
    }
  }
}

/** The field of a saved event or of a source, numbered `second`, of the event at `position` that `name` names. */
function pairField(name: string, position: number, second: number): PreviewField | undefined {
  switch (name) {
    case PREVIEW_FIELDS.answer(position, second): {
      return { kind: 'answer', position, playerEventId: second };
    }
    case PREVIEW_FIELDS.keepAsDistinct(position, second): {
      return { kind: 'keep_as_distinct', position, playerEventId: second };
    }
    case PREVIEW_FIELDS.verdict(position, second): {
      return { kind: 'verdict', position, sourcePosition: second };
    }
    default: {
      return undefined;
    }
  }
}

/**
 * The field that `name` names, the inverse of `PREVIEW_FIELDS` (IMP-11, IMP-23 to IMP-26,
 * IMP-28, IMP-37), or undefined for any name that `PREVIEW_FIELDS` does not write: a foreign
 * one, one with a number missing or too many, or with a number that is no positive integer.
 * The numbers read are written again and the whole name compared, so that another writing
 * of the same number (`03`, `1e3`) names nothing.
 */
export function readPreviewField(name: string): PreviewField | undefined {
  const [position, second] = name
    .split(SEPARATOR)
    .slice(1)
    .map((text) => numberOf(text));
  if (position === undefined) {
    return plainField(name);
  }
  return second === undefined ? eventField(name, position) : pairField(name, position, second);
}

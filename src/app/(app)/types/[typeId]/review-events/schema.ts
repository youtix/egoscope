// The reading of a review form of the events to review: the owner's choice and, for a
// reassignment or a distribution, its target, as the taxonomy operations take them
// (TAX-25, TAX-29). The operations judge the target; this reading only finds it.

import { err, ok } from '@/lib/result';

import { CHOICE_FIELD, REVIEW_CHOICES, TARGET_FIELD } from './review-fields';

import type { ReviewChoiceValue } from './review-fields';
import type { Result } from '@/lib/result';
import type { DistributionChoice, RequalificationChoice } from '@/lib/taxonomy';

/** A choice read from a review form, with the operation it goes to by the mark it settles. */
export type ReviewRequest =
  | Readonly<{ mark: 'to_requalify'; choice: RequalificationChoice }>
  | Readonly<{ mark: 'to_distribute'; choice: DistributionChoice }>;

/** Why a review form cannot be read: no choice, a choice of no list, or a target left out. */
export type FormRefusal =
  | Readonly<{ kind: 'choice_missing' }>
  | Readonly<{ kind: 'choice_unknown' }>
  | Readonly<{ kind: 'target_missing' }>;

const CHOICES: ReadonlySet<string> = new Set(Object.values(REVIEW_CHOICES));

/** Whether `value` is a choice that a review form sends. */
const isChoice = (value: string): value is ReviewChoiceValue => CHOICES.has(value);

/** The text that `formData` sends under `name`, empty when it sends none or a file. */
function textOf(formData: FormData, name: string): string {
  const value = formData.get(name);
  return typeof value === 'string' ? value : '';
}

/** The request of a choice that names its target, or the refusal of a target left out. */
function withTarget(
  formData: FormData,
  request: (eventTypeId: string) => ReviewRequest,
): Result<ReviewRequest, FormRefusal> {
  const target = textOf(formData, TARGET_FIELD);
  return target === '' ? err({ kind: 'target_missing' }) : ok(request(target));
}

/**
 * The choice of a review form (TAX-25, TAX-29): conforms, reassigned with its target or
 * does not conform for an event to requalify; distributed with its target or fits none for
 * an event to distribute. Refuses a form that sends no choice, one of no list, or a
 * reassignment or a distribution without its target.
 */
export function readReview(formData: FormData): Result<ReviewRequest, FormRefusal> {
  const choice = textOf(formData, CHOICE_FIELD);
  if (choice === '') {
    return err({ kind: 'choice_missing' });
  }
  if (!isChoice(choice)) {
    return err({ kind: 'choice_unknown' });
  }
  switch (choice) {
    case 'conforms':
    case 'non_conforming': {
      return ok({ mark: 'to_requalify', choice: { kind: choice } });
    }
    case 'reassigned': {
      return withTarget(formData, (eventTypeId) => ({
        mark: 'to_requalify',
        choice: { kind: 'reassigned', eventTypeId },
      }));
    }
    case 'distributed': {
      return withTarget(formData, (eventTypeId) => ({
        mark: 'to_distribute',
        choice: { kind: 'distributed', eventTypeId },
      }));
    }
    case 'fits_none': {
      return ok({ mark: 'to_distribute', choice: { kind: 'fits_none' } });
    }
  }
}

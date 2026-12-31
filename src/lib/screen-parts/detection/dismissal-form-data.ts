// The names under which the reason and the comment of a dismissal are sent, the closed list
// of reasons, the reading of a form's data into the dismissal that
// events.setDetectedStatus takes, and the words of what that operation refuses in the
// comment. A plain module: a server module that imported these names from a client
// component would get a client reference, not the values.

import { err, ok } from '@/lib/result';
import { formatCount, sentence } from '@/lib/wording';

import type { DismissalReason, NewDismissal, TextProblem } from '@/lib/events';
import type { Result } from '@/lib/result';
import type { FieldErrors } from '@/lib/ui';

/**
 * The names of the two entries of a dismissal's form data (DET-43): a stored value of
 * DismissalReason, and the comment as typed. The event and its version are not in the
 * form: the screen binds them to its action.
 */
export const DISMISSAL_FIELDS = { reason: 'reason', comment: 'comment' } as const;

/** The closed list of reasons, in the order of DET-43 and of glossary section 4.1. */
export const DISMISSAL_REASONS = [
  'not_an_event',
  'no_validated_type_fits',
  'old_fact',
  'non_public_or_unverifiable',
  'duplicate_of_historical_event',
  'other',
] as const satisfies readonly DismissalReason[];

/** What is wrong with one breach of the wording rules by the comment (DSN-20, DSN-21). */
function breachSentence(breach: Exclude<TextProblem, 'required'>[number]): string {
  return breach.kind === 'too_long'
    ? sentence('detection.dismissalCommentTooLong', {
        length: formatCount(breach.length),
        max: formatCount(breach.maxLength),
      })
    : sentence('detection.dismissalCommentQuotationMark', { character: breach.character });
}

/**
 * The dismissal that `formData` holds, or the error of a reason that is missing or outside
 * the closed list (DET-43). The comment goes with the reason `other` alone, so that no
 * text the owner thinks discarded is stored. The comment is not judged here:
 * events.setDetectedStatus judges it after the version (CL-IHM-18).
 */
export function readDismissal(formData: FormData): Result<NewDismissal, FieldErrors> {
  const sent = formData.get(DISMISSAL_FIELDS.reason);
  const reason = DISMISSAL_REASONS.find((value) => value === sent);
  if (reason === undefined) {
    return err({ [DISMISSAL_FIELDS.reason]: sentence('detection.dismissalReasonMissing') });
  }
  if (reason !== 'other') {
    return ok({ reason });
  }
  const comment = formData.get(DISMISSAL_FIELDS.comment);
  return ok({ reason, comment: typeof comment === 'string' ? comment : '' });
}

/**
 * The words of what events.setDetectedStatus refuses in the comment of a dismissal, under
 * the name of its field, one sentence for each breach (DET-43, DSN-20, DSN-21).
 */
export function commentErrors(problem: TextProblem): FieldErrors {
  return {
    [DISMISSAL_FIELDS.comment]:
      problem === 'required'
        ? sentence('detection.dismissalCommentMissing')
        : problem.map((breach) => breachSentence(breach)).join(' '),
  };
}

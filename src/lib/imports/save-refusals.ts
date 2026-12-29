// The judgment of a save (IMP-03, IMP-07, IMP-08, IMP-24, IMP-29, CL-IMP-28, CL-IHM-18): the
// preview recomputed at the save against the one that the owner confirmed. Pure: it reads no
// database and no clock. Internal to the module, out of its barrel.
import 'server-only';

import { err, ok } from '@/lib/result';

import type { CheckRefusal, ComputedPreview } from './preview-compute';
import type { Confirmation, Preview } from './preview-content';
import type { Result } from '@/lib/result';

/**
 * What the owner confirmed on the preview that the screen showed: an import into a canceled
 * request (IMP-08), the attachment of the result (IMP-07), what the replacement deletes
 * (IMP-29), the events refused and left out (IMP-24) and the flagged events recorded all
 * the same (CL-IMP-28), each count as he read it, null when he did not confirm it.
 */
export type SaveConfirmations = Readonly<{
  canceledRequest: boolean;
  attachment: boolean;
  replacement: Readonly<{ deletedCount: number; correctedCount: number }> | null;
  refusedEvents: number | null;
  flaggedEvents: number | null;
}>;

/** A confirmation that a save needs: one that the preview lists, or that of its flagged events (CL-IMP-28). */
type NeededConfirmation = Confirmation | 'flagged_events';

/**
 * Why a save writes nothing (IMP-03, CL-IHM-18): no such request; a preview that is no
 * longer the one the owner confirmed, with what the check answers now; a split choice or
 * the answer on a possible duplicate still awaited; or the confirmations not given, in the
 * order that the preview lists them, that of the flagged events last.
 */
export type SaveRefusal =
  | Readonly<{ kind: 'request_not_found' }>
  | Readonly<{
      kind: 'preview_out_of_date';
      checked: Result<Preview, Extract<CheckRefusal, Readonly<{ kind: 'result_refused' }>>>;
    }>
  | Readonly<{ kind: 'answers_missing'; preview: Preview }>
  | Readonly<{
      kind: 'confirmations_missing';
      preview: Preview;
      missing: readonly NeededConfirmation[];
    }>;

/** How a needed confirmation stands: given, not given, or given on another count than the preview's. */
type Standing = 'given' | 'missing' | 'other_count';

/** The standing of a confirmation given on `confirmed` when the preview says `count`. */
function countStanding(confirmed: number | null, count: number): Standing {
  if (confirmed === null) {
    return 'missing';
  }
  return confirmed === count ? 'given' : 'other_count';
}

/** The standing of the confirmation of a replacement, on both of its counts (IMP-29). */
function replacementStanding(
  confirmed: SaveConfirmations['replacement'],
  announced: Preview['replacement'],
): Standing {
  if (confirmed === null) {
    return 'missing';
  }
  const isSame =
    confirmed.deletedCount === announced?.deletedCount &&
    confirmed.correctedCount === announced.correctedCount;
  return isSame ? 'given' : 'other_count';
}

/** The standing of the confirmation `needed` of `preview`. */
function standingOf(
  needed: NeededConfirmation,
  { replacement, tally }: Preview,
  confirmations: SaveConfirmations,
): Standing {
  switch (needed) {
    case 'canceled_request': {
      return confirmations.canceledRequest ? 'given' : 'missing';
    }
    case 'replacement': {
      return replacementStanding(confirmations.replacement, replacement);
    }
    case 'partial_import': {
      return countStanding(confirmations.refusedEvents, tally.refused);
    }
    case 'attachment': {
      return confirmations.attachment ? 'given' : 'missing';
    }
    case 'flagged_events': {
      return countStanding(confirmations.flaggedEvents, tally.flagged);
    }
  }
}

/**
 * Judges a save from `computed`, the preview recomputed in its transaction, refusal included
 * (IMP-03, IMP-07, IMP-08, IMP-24, IMP-25, IMP-29, CL-IMP-28, CL-IHM-18): the computed
 * preview as it came, or the first refusal that holds. An unknown request comes first; then
 * a preview out of date, the result being refused whole now, its digest not being
 * `shownDigest`, or a needed confirmation being given on another count; only then what is
 * missing, the owner's answers before his confirmations, so that a stale save is always out
 * of date. A confirmation that the preview does not need is ignored.
 */
export function judgeSave(
  computed: Result<ComputedPreview, CheckRefusal>,
  {
    shownDigest,
    confirmations,
  }: Readonly<{ shownDigest: string; confirmations: SaveConfirmations }>,
): Result<ComputedPreview, SaveRefusal> {
  if (!computed.ok) {
    const { error } = computed;
    return error.kind === 'request_not_found'
      ? err(error)
      : err({ kind: 'preview_out_of_date', checked: err(error) });
  }
  const { preview } = computed.value;
  const { tally } = preview;
  const needed: readonly NeededConfirmation[] =
    tally.flagged > 0 ? [...preview.confirmations, 'flagged_events'] : preview.confirmations;
  const withStanding = (standing: Standing): readonly NeededConfirmation[] =>
    needed.filter((one) => standingOf(one, preview, confirmations) === standing);
  if (preview.digest !== shownDigest || withStanding('other_count').length > 0) {
    return err({ kind: 'preview_out_of_date', checked: ok(preview) });
  }
  if (tally.awaitingSplitChoice > 0 || tally.awaitingAnswers > 0) {
    return err({ kind: 'answers_missing', preview });
  }
  const missing = withStanding('missing');
  return missing.length > 0 ? err({ kind: 'confirmations_missing', preview, missing }) : computed;
}

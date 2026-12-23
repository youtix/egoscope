import { formatInstant } from '@/lib/time';
import { sentence, valueLabel } from '@/lib/wording';

import { termLabel } from './first-labels';

import type { IsPlain } from './first-labels';
import type { VerdictAndConfidence, VerdictChangeEntry } from '@/lib/sensitivity';
import type { VerdictHistoryProps, VerdictHistoryState } from '@/lib/ui';
import type { SentenceKey } from '@/lib/wording';

type Verdict = VerdictAndConfidence['verdict'];

// The words of each verdict level, direction and profile confidence, those the Verdict
// figure and the summary write (SEN-23 to SEN-25).
const LEVEL_WORDS = {
  inconclusive: 'sensitivity.inconclusive',
  possible: 'sensitivity.possible',
  probable: 'sensitivity.probable',
} as const satisfies Record<Verdict['level'], SentenceKey>;
const DIRECTION_WORDS = {
  increase: 'sensitivity.increase',
  decrease: 'sensitivity.decrease',
} as const satisfies Record<NonNullable<Verdict['direction']>, SentenceKey>;
const CONFIDENCE_WORDS = {
  low: 'sensitivity.lowConfidence',
  medium: 'sensitivity.mediumConfidence',
  high: 'sensitivity.highConfidence',
} as const satisfies Record<VerdictAndConfidence['profileConfidence'], SentenceKey>;

/** A verdict and a confidence in words: "possible, increase" and "Medium" (SEN-23, SEN-24, SEN-25). */
function stateOf({ verdict, profileConfidence }: VerdictAndConfidence): VerdictHistoryState {
  const level = sentence(LEVEL_WORDS[verdict.level]);
  return {
    verdict:
      verdict.direction === null
        ? level
        : sentence('sensitivity.levelAndDirection', {
            level,
            direction: sentence(DIRECTION_WORDS[verdict.direction]),
          }),
    confidence: sentence(CONFIDENCE_WORDS[profileConfidence]),
  };
}

/**
 * The props of the verdict history of a profile or a trend (SEN-37, IHM-56): each
 * change in the order of `entries`, dated in the owner's `zone`, with the old and the
 * new verdict and profile confidence in words and its cause, and why the history is
 * empty before any change. The verdict and the profile confidence of each change label
 * their facts as their glossary terms, which open their definitions at their first label
 * in the block alone, by the block's tracker `isPlain`, which its other parts share
 * (IHM-15, CL-IHM-26).
 */
export function verdictHistoryProps(
  entries: readonly VerdictChangeEntry[],
  zone: string,
  isPlain: IsPlain,
): VerdictHistoryProps {
  return {
    heading: sentence('sensitivity.verdictHistory'),
    labels: {
      before: sentence('taxonomy.contentBefore'),
      after: sentence('taxonomy.contentAfter'),
      cause: sentence('sensitivity.changeCause'),
    },
    entries: entries.map((entry, index) => ({
      key: String(index),
      changedAt: formatInstant(entry.changedAt, zone, 'short'),
      terms: {
        verdict: termLabel('verdict', isPlain),
        confidence: termLabel('profileConfidence', isPlain),
      },
      before: stateOf(entry.from),
      after: stateOf(entry.to),
      cause: valueLabel('VerdictChangeCause', entry.cause),
    })),
    empty: {
      title: sentence('taxonomy.noChangeTitle'),
      reason: sentence('sensitivity.noVerdictChange'),
    },
  };
}

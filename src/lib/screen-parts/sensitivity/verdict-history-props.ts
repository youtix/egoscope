import { formatInstant } from '@/lib/time';
import { definition, sentence, valueLabel } from '@/lib/wording';

import type { VerdictAndConfidence, VerdictChangeEntry } from '@/lib/sensitivity';
import type { VerdictHistoryProps, VerdictHistoryState } from '@/lib/ui';
import type { SentenceKey } from '@/lib/wording';

type Verdict = VerdictAndConfidence['verdict'];

// The words of each verdict level, direction and profile confidence, those the Verdict
// figure and the summary write (SEN-23 to SEN-25).
const LEVEL_WORDS: Readonly<Record<Verdict['level'], SentenceKey>> = {
  inconclusive: 'sensitivity.inconclusive',
  possible: 'sensitivity.possible',
  probable: 'sensitivity.probable',
};
const DIRECTION_WORDS: Readonly<Record<NonNullable<Verdict['direction']>, SentenceKey>> = {
  increase: 'sensitivity.increase',
  decrease: 'sensitivity.decrease',
};
const CONFIDENCE_WORDS: Readonly<Record<VerdictAndConfidence['profileConfidence'], SentenceKey>> = {
  low: 'sensitivity.lowConfidence',
  medium: 'sensitivity.mediumConfidence',
  high: 'sensitivity.highConfidence',
};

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
 * empty before any change. The verdict and the profile confidence label their facts
 * as their glossary terms, whose definitions open from the first change (CL-IHM-26).
 */
export function verdictHistoryProps(
  entries: readonly VerdictChangeEntry[],
  zone: string,
): VerdictHistoryProps {
  return {
    heading: sentence('sensitivity.verdictHistory'),
    labels: {
      verdict: { text: definition('verdict').label, term: 'verdict', plain: false },
      confidence: {
        text: definition('profileConfidence').label,
        term: 'profileConfidence',
        plain: false,
      },
      before: sentence('taxonomy.contentBefore'),
      after: sentence('taxonomy.contentAfter'),
      cause: sentence('sensitivity.changeCause'),
    },
    entries: entries.map((entry, index) => ({
      key: String(index),
      changedAt: formatInstant(entry.changedAt, zone, 'short'),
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

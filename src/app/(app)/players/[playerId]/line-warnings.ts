import { sentence } from '@/lib/wording';

import type { TypeCoverageEntry } from '@/lib/backtests';
import type { ProfileWarning, SwitchableCriterion } from '@/lib/sensitivity';

/** The label of a criterion that a type can switch off (record 0016, CL-SEN-13). */
function criterionLabel(criterion: SwitchableCriterion): string {
  switch (criterion) {
    case 'playing_time_too_low': {
      return sentence('sensitivity.playingTimeTooLow');
    }
    case 'injury_return': {
      return sentence('sensitivity.injuryReturn');
    }
    case 'unusual_stakes': {
      return sentence('sensitivity.unusualStakes');
    }
    case 'opponent_strength': {
      return sentence('sensitivity.opponentStrength');
    }
    case 'co_occurring': {
      return sentence('sensitivity.coOccurring');
    }
  }
}

/**
 * Whether the coverage of an included type is incomplete (SEN-46, BKT-06, TAX-24,
 * CL-BKT-05): covered only under sheet versions older than its latest broadening, or a
 * period that ends on or after the first day of his career that no counting period holds,
 * so that a hole lies before it.
 */
function isIncomplete(entry: TypeCoverageEntry): boolean {
  const { firstUncoveredOn } = entry;
  return (
    entry.isCoveredUnderEarlierVersion ||
    (firstUncoveredOn !== null &&
      entry.coveredPeriods.some((period) => period.endOn >= firstUncoveredOn))
  );
}

/** The coverage warnings of a research type (SEN-46), none for a type that the coverage never lists (CL-JOU-23, CL-SEN-03). */
function coverageWarnings(entry: TypeCoverageEntry | undefined): readonly string[] {
  if (entry === undefined) {
    return [];
  }
  if (!entry.isIncluded) {
    return [sentence('sensitivity.typeNotCovered')];
  }
  return isIncomplete(entry) ? [sentence('sensitivity.incompleteProfile')] : [];
}

/**
 * The text of a profile warning on its line: the permanent warning of a criterion switched
 * off for the type, on every profile (record 0016, CL-SEN-13), and the mentions of a
 * calendar-derived profile (CL-SEN-03, CL-STA-24, CL-JOU-16, CL-JOU-18). The exclusion of
 * every case for unusual stakes shows on the profile detail (IHM-24).
 */
function warningText(warning: ProfileWarning): readonly string[] {
  switch (warning.kind) {
    case 'confounder_not_separable': {
      const criterion = criterionLabel(warning.criterion);
      return [sentence('sensitivity.criterionSwitchedOff', { criterion })];
    }
    case 'birthday_not_recorded': {
      return [sentence('sensitivity.birthdayNotRecorded')];
    }
    case 'birthday_counted_from': {
      return [sentence('sensitivity.birthdayCountedFrom', { season: warning.season })];
    }
    case 'team_history_from': {
      return [sentence('sensitivity.teamHistoryFrom', { season: warning.season })];
    }
    case 'all_excluded_for_unusual_stakes': {
      return [];
    }
  }
}

/**
 * The warnings of a line of the profiles block (IHM-23, SEN-46): the coverage warnings of
 * a research type first, which a calendar-derived type, never listed by the coverage,
 * does not have, then those of its profile, in their order.
 */
export function lineWarnings(
  warnings: readonly ProfileWarning[],
  entry: TypeCoverageEntry | undefined,
): readonly string[] {
  const own = warnings.flatMap((warning) => warningText(warning));
  return [...coverageWarnings(entry), ...own];
}

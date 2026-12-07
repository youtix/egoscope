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
 * CL-BKT-05, CL-BKT-07): covered only under sheet versions older than its latest
 * broadening; or the first day of his career that no counting period holds lies before a
 * covered period, a hole, or within what an imported request planned: a cut answer, a
 * type that the import left out or a part that a reduction took out. The days gone by
 * since the end of the last planned period are no gap (BKT-09).
 */
function isIncomplete(entry: TypeCoverageEntry, plannedEndOn: string | undefined): boolean {
  const { firstUncoveredOn } = entry;
  return (
    entry.isCoveredUnderEarlierVersion ||
    (firstUncoveredOn !== null &&
      (entry.coveredPeriods.some((period) => period.endOn >= firstUncoveredOn) ||
        (plannedEndOn !== undefined && plannedEndOn >= firstUncoveredOn)))
  );
}

/** The coverage warnings of a research type (SEN-46), none for a type that the coverage never lists (CL-JOU-23, CL-SEN-03). */
function coverageWarnings(
  entry: TypeCoverageEntry | undefined,
  plannedEndOn: string | undefined,
): readonly string[] {
  if (entry === undefined) {
    return [];
  }
  if (!entry.isIncluded) {
    return [sentence('sensitivity.typeNotCovered')];
  }
  return isIncomplete(entry, plannedEndOn) ? [sentence('sensitivity.incompleteProfile')] : [];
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
 * does not have, then those of its profile, in their order. `plannedEndOn` is the last
 * day that the player's imported requests planned the type to, none when none planned it.
 */
export function lineWarnings(
  warnings: readonly ProfileWarning[],
  entry: TypeCoverageEntry | undefined,
  plannedEndOn: string | undefined,
): readonly string[] {
  const own = warnings.flatMap((warning) => warningText(warning));
  return [...coverageWarnings(entry, plannedEndOn), ...own];
}

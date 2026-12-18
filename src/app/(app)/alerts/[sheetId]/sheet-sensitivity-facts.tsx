import { formatInstant } from '@/lib/time';
import { formatCount, sentence, valueLabel } from '@/lib/wording';

import type { SheetSnapshot } from '@/lib/alerts';
import type { DoubtfulCaseCriterion, ProfileWarning } from '@/lib/sensitivity';
import type { ConfidenceStepDownReason } from '@/lib/stats-engine';
import type { ReactNode } from 'react';

/**
 * The facts of a section's profile that its snapshot keeps in its detail, which the screen
 * reads and passes as they are (ALE-09, SEN-25, SEN-33, SEN-46, record 0016): why its
 * confidence is lower, its warnings, whether its coverage is incomplete, its cases on an
 * earlier sheet version, and its excluded cases by criterion.
 */
export type ProfileFacts = Readonly<{
  confidenceReasons: readonly ConfidenceStepDownReason[];
  warnings: readonly ProfileWarning[];
  isIncompleteProfile: boolean;
  earlierVersionCaseCount: number;
  excludedByCriterion: readonly Readonly<{ criterion: DoubtfulCaseCriterion; count: number }>[];
}>;

/** A label and its value on one line that wraps. */
export function Line({
  label,
  children,
}: Readonly<{ label: ReactNode; children: ReactNode }>): ReactNode {
  return (
    <p className="flex flex-wrap items-baseline gap-x-2 text-sm">
      <span className="font-medium">{label}</span>
      {children}
    </p>
  );
}

/** The excluded cases, with their number by criterion (ALE-09, SEN-33). */
export function excludedOf({ excludedCount }: SheetSnapshot, facts: ProfileFacts): ReactNode {
  return excludedCount === null ? null : (
    <Line label={sentence('alerts.excludedCases')}>
      <span>{formatCount(excludedCount)}</span>
      {facts.excludedByCriterion.map(({ criterion, count }) => (
        <span key={criterion}>
          {valueLabel('DoubtfulCaseCriterion', criterion)} {formatCount(count)}
        </span>
      ))}
    </Line>
  );
}

/** The text of a profile warning (SEN-46, record 0016, CL-SEN-03), none for one that the profile detail shows. */
function warningText(warning: ProfileWarning): string | null {
  switch (warning.kind) {
    case 'confounder_not_separable': {
      const criterion = valueLabel('DoubtfulCaseCriterion', warning.criterion);
      return sentence('sensitivity.criterionSwitchedOff', { criterion });
    }
    case 'birthday_not_recorded': {
      return sentence('sensitivity.birthdayNotRecorded');
    }
    case 'birthday_counted_from': {
      return sentence('sensitivity.birthdayCountedFrom', { season: warning.season });
    }
    case 'team_history_from': {
      return sentence('sensitivity.teamHistoryFrom', { season: warning.season });
    }
    case 'all_excluded_for_unusual_stakes': {
      return null;
    }
  }
}

/**
 * The facts every profile shows: why its confidence is lower, its warnings and cases on an
 * earlier sheet version, the case threshold in force and the date of its calculation
 * (ALE-09, SEN-25, SEN-46, record 0016).
 */
export function profileFacts(profile: SheetSnapshot, facts: ProfileFacts, zone: string): ReactNode {
  const warnings = [
    ...(facts.isIncompleteProfile ? [sentence('sensitivity.incompleteProfile')] : []),
    ...facts.warnings.flatMap((warning) => warningText(warning) ?? []),
  ];
  const { validCaseThreshold } = profile;
  return (
    <>
      {facts.confidenceReasons.length > 0 && (
        <Line label={sentence('sensitivity.whyLower')}>
          {facts.confidenceReasons.map((reason) => (
            <span key={reason}>{valueLabel('ConfidenceStepDownReason', reason)}</span>
          ))}
        </Line>
      )}
      {warnings.map((text) => (
        <p key={text} className="text-sm first-letter:uppercase">
          {text}
        </p>
      ))}
      {facts.earlierVersionCaseCount > 0 && (
        <Line label={sentence('sensitivity.earlierVersionCases')}>
          {formatCount(facts.earlierVersionCaseCount)}
        </Line>
      )}
      {validCaseThreshold !== null && (
        <Line label={sentence('sensitivity.caseThreshold')}>{formatCount(validCaseThreshold)}</Line>
      )}
      <Line label={sentence('sensitivity.lastCalculation')}>
        {formatInstant(profile.computedAt, zone, 'full')}
      </Line>
    </>
  );
}

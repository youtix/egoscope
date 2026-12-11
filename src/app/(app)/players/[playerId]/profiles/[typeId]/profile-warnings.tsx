import { formatInstant } from '@/lib/time';
import { GlossaryTerm, StatusPill } from '@/lib/ui';
import { formatCount, sentence, valueLabel } from '@/lib/wording';

import type { CoverageWarningKind } from '@/lib/backtests';
import type { CalculationValues, ProfileDetail, ProfileWarning } from '@/lib/sensitivity';
import type { ReactNode } from 'react';

/** What the notices and the warnings read of a profile. */
type WarnedProfile = Pick<ProfileDetail, 'notices' | 'warnings' | 'earlierVersionCaseCount'> &
  Readonly<{ values: Pick<CalculationValues, 'computedAt'> }>;

/**
 * The notices and warnings of a profile: the profile, the coverage warning of its type for
 * the player, the sum of his remaining refusals, and the owner's zone.
 */
type ProfileWarningsProps = Readonly<{
  profile: WarnedProfile;
  coverageWarning: CoverageWarningKind | null;
  remainingRefusals: number;
  zone: string;
}>;

/**
 * The text of a warning of the profile itself (SEN-46, ADR 0016, CL-SEN-13, CL-SEN-03,
 * CL-STA-24, CL-JOU-16, CL-JOU-18): the criterion switched off for the type, by the label
 * of the criterion; every case excluded for unusual stakes; and the mentions of a
 * calendar-derived profile.
 */
function warningText(warning: ProfileWarning): string {
  switch (warning.kind) {
    case 'confounder_not_separable': {
      const criterion = valueLabel('DoubtfulCaseCriterion', warning.criterion);
      return sentence('sensitivity.criterionSwitchedOff', { criterion });
    }
    case 'all_excluded_for_unusual_stakes': {
      return sentence('sensitivity.allExcludedForUnusualStakes');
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
  }
}

/** A warning of the list: its key and what it shows. */
type WarningItem = Readonly<{ key: string; content: ReactNode }>;

/** A count of the list with its label, while it counts something (SEN-46, TAX-25, CL-SEN-22). */
function countItem(key: string, term: ReactNode, count: number): readonly WarningItem[] {
  return count > 0
    ? [
        {
          key,
          content: (
            <span className="flex flex-wrap gap-x-2">
              {term} <span>{formatCount(count)}</span>
            </span>
          ),
        },
      ]
    : [];
}

/**
 * The warnings of a profile, none of which changes its verdict (SEN-46, CL-SEN-13,
 * CL-SEN-22): the coverage warning of a research type, then those of the profile in their
 * order, then its cases on an earlier sheet version and the player's remaining refusals,
 * each while there are some.
 */
function warningItems({
  coverageWarning: kind,
  profile,
  remainingRefusals,
}: ProfileWarningsProps): readonly WarningItem[] {
  return [
    ...(kind === null ? [] : [{ key: kind, content: valueLabel('CoverageWarningKind', kind) }]),
    ...profile.warnings.map((warning) => ({ key: warning.kind, content: warningText(warning) })),
    ...countItem(
      'earlier-version',
      <span>{sentence('sensitivity.earlierVersionCases')}</span>,
      profile.earlierVersionCaseCount,
    ),
    ...countItem('refusals', <GlossaryTerm term="remainingRefusals" />, remainingRefusals),
  ];
}

/**
 * The state of the profile's values: archived, and a calculation under way, a
 * recalculation or a wait for statistics, beside the date of its last complete values,
 * which stay shown and are never presented as final (SEN-19, SEN-36, IHM-48, CL-SEN-16).
 */
function noticesOf({ notices, values }: WarnedProfile, zone: string): ReactNode {
  const isRecalculating = notices.includes('recalculating');
  const isAwaitingStatistics = notices.includes('awaiting_statistics');
  const date = formatInstant(values.computedAt, zone, 'full');
  return (
    <>
      {notices.includes('archived') && <StatusPill label={sentence('sensitivity.archived')} />}
      {isRecalculating && (
        <StatusPill label={sentence('sensitivity.recalculationInProgress')} tone="info" />
      )}
      {isAwaitingStatistics && (
        <StatusPill label={sentence('sensitivity.awaitingStatistics')} tone="info" />
      )}
      {(isRecalculating || isAwaitingStatistics) && (
        <p className="text-sm text-ink-muted">
          {sentence('sensitivity.lastCompleteValuesOf', { date })}
        </p>
      )}
    </>
  );
}

/**
 * The notices and the warnings of a profile detail (IHM-24, IHM-48, SEN-19, SEN-36,
 * SEN-46, CL-SEN-13, CL-SEN-22), the warnings in a list while there are some, the date
 * of the last complete values written in the owner's zone.
 */
export function ProfileWarnings(props: ProfileWarningsProps): ReactNode {
  const items = warningItems(props);
  return (
    <>
      {noticesOf(props.profile, props.zone)}
      {items.length > 0 && (
        <ul className="flex flex-col gap-1 text-sm">
          {items.map((item) => (
            <li key={item.key} className="first-letter:uppercase">
              {item.content}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

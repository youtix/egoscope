import { paths } from '@/lib/navigation';
import {
  CountOrShare,
  DefinitionList,
  GlossaryTerm,
  MeanGap,
  OriginBreakdown,
  TextLink,
  Verdict,
} from '@/lib/ui';
import { formatCount, sentence, valueLabel } from '@/lib/wording';

import type { ShownTrend } from './queries';
import type { CalculationValues, TrendDetail } from '@/lib/sensitivity';
import type { DefinitionItem } from '@/lib/ui';
import type { ReactNode } from 'react';

/** The reason of each step down of the confidence, a dominant player among them, while it stepped down (SEN-25, SEN-29). */
function stepDownsOf({ confidenceStepDownReasons: reasons }: CalculationValues): ReactNode {
  return reasons.length === 0 ? null : (
    <DefinitionList
      items={[
        {
          key: 'why-lower',
          term: sentence('sensitivity.whyLower'),
          details: (
            <ul className="flex flex-col gap-0.5">
              {reasons.map((reason) => (
                <li key={reason}>{valueLabel('ConfidenceStepDownReason', reason)}</li>
              ))}
            </ul>
          ),
        },
      ]}
    />
  );
}

/**
 * Whether the verdict is fragile and, by their numbers, linked to their sheets, the cases
 * without which it no longer holds; "Fragile" alone when none is named (SEN-26, CL-SEN-14).
 */
function fragilityOf({ values, casesWithoutWhichVerdictChanges: caseIds }: TrendDetail): ReactNode {
  return values.isFragile ? (
    <div className="flex flex-col gap-1">
      <p className="font-semibold">
        <GlossaryTerm term="fragileVerdict" />
      </p>
      {caseIds.length > 0 && (
        <ul className="flex flex-col gap-1">
          {caseIds.map((id) => (
            <li key={id}>
              <TextLink
                href={paths.case(id)}
                label={sentence('sensitivity.verdictHoldsWithoutCase', { case: String(id) })}
              />
            </li>
          ))}
        </ul>
      )}
    </div>
  ) : null;
}

/** The mean gap with its range and valid cases (SEN-38, IHM-45), none while the cases give none (CL-SEN-15). */
function meanGapOf({ gaps, tally }: CalculationValues): ReactNode {
  const { meanGap, rangeLow, rangeHigh } = gaps;
  return meanGap === null || rangeLow === null || rangeHigh === null ? null : (
    <MeanGap
      meanGap={meanGap}
      rangeLow={rangeLow}
      rangeHigh={rangeHigh}
      validCount={tally.validCount}
    />
  );
}

/**
 * What the trend says of the players behind it (SEN-28, SEN-46, CL-SEN-21, CL-SEN-30): the
 * distinct ones; the share of the valid cases that one of them brings at most, none without
 * a valid case (CL-SEN-15); the cases on an earlier sheet version while there are some; and
 * the players whose profile is incomplete, for a type whose coverage is read.
 */
function playerFacts(shown: ShownTrend): readonly DefinitionItem[] {
  const { trend, incompleteProfileCount, countsBelowCases } = shown;
  const { validCount } = trend.values.tally;
  return [
    {
      key: 'players',
      term: <GlossaryTerm term="followedPlayer" label={sentence('sensitivity.distinctPlayers')} />,
      details: formatCount(trend.distinctPlayerCount),
    },
    ...(validCount === 0
      ? []
      : [
          {
            term: sentence('sensitivity.topContributorShare'),
            details: (
              <CountOrShare
                part={trend.topContributorValidCount}
                whole={validCount}
                countsBelowCases={countsBelowCases}
              />
            ),
          },
        ]),
    ...(trend.earlierVersionCaseCount === 0
      ? []
      : [
          {
            term: sentence('sensitivity.earlierVersionCases'),
            details: formatCount(trend.earlierVersionCaseCount),
          },
        ]),
    ...(incompleteProfileCount === null
      ? []
      : [
          {
            term: sentence('sensitivity.incompleteProfiles'),
            details: formatCount(incompleteProfileCount),
          },
        ]),
  ];
}

/**
 * The figures of a general trend (SEN-28 to SEN-31, SEN-26, SEN-38, IHM-45, IHM-46,
 * CL-IHM-24): the reminder that it describes all observed players; its verdict, under the
 * case threshold too, with its confidence and why it is lower; its fragility; its mean gap;
 * its valid cases by origin; and what it says of the players behind it, none of them named.
 */
export function TrendFigures({ shown }: Readonly<{ shown: ShownTrend }>): ReactNode {
  const { trend } = shown;
  const { values } = trend;
  return (
    <>
      <p className="text-sm text-ink-muted">{sentence('sensitivity.generalTrendReminder')}</p>
      <Verdict
        verdict={values.verdict}
        confidence={values.profileConfidence}
        validCount={values.tally.validCount}
      />
      {stepDownsOf(values)}
      {fragilityOf(trend)}
      {meanGapOf(values)}
      <OriginBreakdown
        historical={values.tally.historicalValidCount}
        tracked={values.tally.trackedValidCount}
      />
      <DefinitionList items={playerFacts(shown)} />
    </>
  );
}

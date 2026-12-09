import { notFound } from 'next/navigation';

import { paths } from '@/lib/navigation';
import { formatInstant } from '@/lib/time';
import {
  Card,
  CountOrShare,
  DefinitionList,
  GlossaryTerm,
  MeanGap,
  MethodNotice,
  OriginBreakdown,
  TextLink,
  Verdict,
} from '@/lib/ui';
import { formatCount, formatGap, sentence, valueLabel } from '@/lib/wording';

import { FirstView } from './first-view';
import { ProfileChecks } from './profile-checks';
import { ProfileTally } from './profile-tally';
import { ProfileWarnings } from './profile-warnings';
import { profileScreen, screenContext } from './queries';

import type { ProfileScreen } from './queries';
import type { CalculationChange } from '@/lib/params';
import type { CalculationValues, ProfileDetail } from '@/lib/sensitivity';
import type { DefinitionItem } from '@/lib/ui';
import type { GapStatistic } from '@/lib/wording';
import type { ReactNode } from 'react';

/** The glossary terms that the summary shows more than once, whose first label opens the definition. */
type ShownTerm = 'verdict' | 'range';

/** Whether a term's label was shown before on the screen: false the first time, true after (IHM-15, CL-IHM-26). */
type IsShownBefore = (term: ShownTerm) => boolean;

/** A tracker of the terms shown so far, so that only the first label of each opens its definition. */
function firstLabels(): IsShownBefore {
  const shown = new Set<ShownTerm>();
  return (term) => {
    const isShownBefore = shown.has(term);
    shown.add(term);
    return isShownBefore;
  };
}

/** A mean gap with its range and valid cases (SEN-38, IHM-45), none while the cases give none (CL-SEN-15). */
function meanGapOf({ gaps, tally }: CalculationValues, isShownBefore: IsShownBefore): ReactNode {
  const { meanGap, rangeLow, rangeHigh } = gaps;
  return meanGap === null || rangeLow === null || rangeHigh === null ? null : (
    <MeanGap
      meanGap={meanGap}
      rangeLow={rangeLow}
      rangeHigh={rangeHigh}
      validCount={tally.validCount}
      plain={isShownBefore('range')}
    />
  );
}

/** A verdict with its profile confidence and valid cases (SEN-38, IHM-45). */
function verdictOf(values: CalculationValues, isShownBefore: IsShownBefore): ReactNode {
  return (
    <Verdict
      verdict={values.verdict}
      confidence={values.profileConfidence}
      validCount={values.tally.validCount}
      plain={isShownBefore('verdict')}
    />
  );
}

/**
 * Whether the verdict is fragile and, by their numbers, linked to their sheets, the cases
 * without which it no longer holds; "Fragile" alone when none is named (SEN-26, CL-SEN-14).
 */
function fragilityOf({
  values,
  casesWithoutWhichVerdictChanges: caseIds,
}: ProfileDetail): ReactNode {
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

/** The reason of each step down of the profile confidence, while it stepped down (SEN-25). */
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

/** A statistic of the gaps, or a dash when the cases do not define it (SEN-20, SEN-22, CL-SEN-15). */
const statisticOf = (value: number | null, statistic: GapStatistic): string =>
  value === null ? sentence('sensitivity.undefinedFigure') : formatGap(value, statistic);

/**
 * The proportions of the valid cases, above zero, below zero and on low-confidence events,
 * each as counts below `countsBelowCases` and as a percentage from it on, and the
 * dispersion, expected noise and signal-to-noise of the gaps; none without a valid case
 * (SEN-20, SEN-39, SEN-43, CL-SEN-15, CL-SEN-21).
 */
function figuresOf({ tally, gaps }: CalculationValues, countsBelowCases: number): ReactNode {
  if (tally.validCount === 0) {
    return null;
  }
  const share = (part: number): ReactNode => (
    <CountOrShare part={part} whole={tally.validCount} countsBelowCases={countsBelowCases} />
  );
  const facts: readonly DefinitionItem[] = [
    { key: 'above', term: sentence('sensitivity.aboveZero'), details: share(tally.aboveZeroCount) },
    { key: 'below', term: sentence('sensitivity.belowZero'), details: share(tally.belowZeroCount) },
    {
      key: 'low-confidence',
      term: sentence('sensitivity.lowConfidenceCases'),
      details: share(tally.lowResearchConfidenceCount),
    },
    {
      key: 'dispersion',
      term: sentence('sensitivity.dispersion'),
      details: statisticOf(gaps.gapDispersion, 'dispersion'),
    },
    {
      key: 'noise',
      term: sentence('sensitivity.expectedNoise'),
      details: statisticOf(gaps.expectedNoise, 'expectedNoise'),
    },
    {
      key: 'ratio',
      term: <GlossaryTerm term="signalToNoiseRatio" />,
      details: statisticOf(gaps.signalToNoise, 'signalToNoise'),
    },
  ];
  return <DefinitionList items={facts} />;
}

/**
 * The player's part of the summary: above the case threshold, his verdict with its
 * confidence and the reasons it is lower, its fragility, his mean gap; below it,
 * "inconclusive for this player" with the threshold that the calculation applied and his
 * mean gap; then his valid cases by origin and the figures (SEN-20, SEN-31, SEN-38,
 * IHM-45, IHM-46, CL-SEN-15).
 */
function playerPart(screen: ProfileScreen, isShownBefore: IsShownBefore): ReactNode {
  const { profile } = screen;
  const { values } = profile;
  const k = formatCount(values.tally.validCount);
  const n = formatCount(values.validCaseThreshold);
  return (
    <>
      {profile.notices.includes('below_threshold') ? (
        <p className="font-semibold first-letter:uppercase">
          {sentence('sensitivity.inconclusiveForPlayer', { k, n })}
        </p>
      ) : (
        <>
          {verdictOf(values, isShownBefore)}
          {stepDownsOf(values)}
          {fragilityOf(profile)}
        </>
      )}
      {meanGapOf(values, isShownBefore)}
      <OriginBreakdown
        historical={values.tally.historicalValidCount}
        tracked={values.tally.trackedValidCount}
      />
      {figuresOf(values, screen.countsBelowCases)}
    </>
  );
}

/**
 * The general trend of the type in the same view, under the title that says it does not
 * describe the player, with the reminder that goes with every trend, never as his verdict
 * (SEN-30, SEN-31, IHM-24); none while the type has none.
 */
function trendPart({ trend }: ProfileDetail, isShownBefore: IsShownBefore): ReactNode {
  return trend === null ? null : (
    <section
      aria-labelledby="profile-trend"
      className="flex flex-col gap-2 rounded-lg border border-line p-3"
    >
      <h2 id="profile-trend" className="font-semibold first-letter:uppercase">
        {sentence('sensitivity.generalTrendTitle')}
      </h2>
      {verdictOf(trend.values, isShownBefore)}
      {meanGapOf(trend.values, isShownBefore)}
      <p className="text-sm text-ink-muted">{sentence('sensitivity.generalTrendReminder')}</p>
    </section>
  );
}

/** The date of the last change of a calculation parameter, linked to its journal entry when it has one (IHM-51, CL-IHM-12). */
function parameterChangeOf(change: CalculationChange, zone: string): ReactNode {
  const date = formatInstant(change.changedAt, zone, 'full');
  return change.journalEntryId === null ? (
    date
  ) : (
    <TextLink href={paths.journal(change.journalEntryId)} label={date} />
  );
}

/** The case threshold that the calculation applied, the date of the calculation and that of the last parameter change (SEN-20, IHM-24, IHM-51). */
function calculationFacts(profile: ProfileDetail, zone: string): readonly DefinitionItem[] {
  const { values, lastCalculationChange: change } = profile;
  return [
    {
      key: 'threshold',
      term: sentence('sensitivity.caseThreshold'),
      details: formatCount(values.validCaseThreshold),
    },
    {
      key: 'calculated',
      term: sentence('sensitivity.lastCalculation'),
      details: formatInstant(values.computedAt, zone, 'full'),
    },
    ...(change === null
      ? []
      : [
          {
            key: 'parameter',
            term: sentence('sensitivity.lastParameterChange'),
            details: parameterChangeOf(change, zone),
          },
        ]),
  ];
}

/**
 * The summary of a profile, as the profile detail shows it (IHM-24, IHM-45, IHM-46,
 * IHM-48, IHM-50, IHM-51, SEN-20, SEN-26, SEN-27, SEN-31, SEN-33, SEN-38, SEN-39, SEN-42,
 * SEN-46): the player and the type; the notices and warnings; the player's verdict or
 * his presentation below the case threshold, his mean gap, valid cases by origin and
 * figures; the type's general trend; the tally; the checks; the case threshold and the
 * dates of the last calculation and of the last parameter change; and the method notice.
 * `zone` is the owner's, in which every date is written.
 */
export function ProfileSummaryView({
  screen,
  zone,
}: Readonly<{ screen: ProfileScreen; zone: string }>): ReactNode {
  const { profile } = screen;
  const isShownBefore = firstLabels();
  // In the order of the screen, so that the first label of a term opens its definition.
  const player = playerPart(screen, isShownBefore);
  const trend = trendPart(profile, isShownBefore);
  const identity: readonly DefinitionItem[] = [
    { key: 'player', term: <GlossaryTerm term="followedPlayer" />, details: screen.playerName },
    { key: 'type', term: <GlossaryTerm term="eventType" />, details: screen.typeName },
  ];
  return (
    <div className="flex flex-col gap-6">
      <Card>
        <DefinitionList items={identity} />
        <ProfileWarnings
          profile={profile}
          coverageWarning={screen.coverageWarning}
          remainingRefusals={screen.remainingRefusals}
          zone={zone}
        />
        {player}
        {trend}
      </Card>
      <ProfileTally values={profile.values} />
      <ProfileChecks
        values={profile.values}
        isRangeShownBefore={isShownBefore('range')}
        isVerdictShownBefore={isShownBefore('verdict')}
      />
      <Card>
        <DefinitionList items={calculationFacts(profile, zone)} />
        <MethodNotice href={paths.method()} />
      </Card>
    </div>
  );
}

/**
 * The summary of the profile that the address names, read for the request, then recorded
 * as the first profile viewed once the device shows it (IHM-24, IHM-53); an address that
 * names no profile shows "This item no longer exists" (CL-IHM-19).
 */
export async function ProfileSummary({
  playerId,
  typeId,
}: Readonly<{ playerId: string; typeId: string }>): Promise<ReactNode> {
  const { db, zone } = await screenContext();
  const screen = await profileScreen(db, playerId, typeId);
  if (screen === null) {
    notFound();
  }
  return (
    <>
      <ProfileSummaryView screen={screen} zone={zone} />
      <FirstView />
    </>
  );
}

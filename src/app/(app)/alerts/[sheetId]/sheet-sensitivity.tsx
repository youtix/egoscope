import {
  Card,
  GlossaryTerm,
  LinkButton,
  MeanGap,
  OriginBreakdown,
  StatusPill,
  Verdict,
} from '@/lib/ui';
import { formatCount, formatGap, sentence, valueLabel } from '@/lib/wording';

import { excludedOf, Line, profileFacts } from './sheet-sensitivity-facts';

import type { ProfileFacts } from './sheet-sensitivity-facts';
import type { SheetSection, SheetSnapshot } from '@/lib/alerts';
import type { SentenceKey } from '@/lib/wording';
import type { ComponentProps, ReactNode } from 'react';

/** A section of the sheet as this block shows it: its frozen snapshots and their facts. */
export type SensitivitySectionView = Readonly<{
  section: Pick<
    SheetSection,
    | 'id'
    | 'eventTypeName'
    | 'profileState'
    | 'profileStatusNotice'
    | 'typeNotCovered'
    | 'profile'
    | 'trend'
    | 'profileChangedSinceIssue'
    | 'currentProfileLink'
  >;
  facts: ProfileFacts;
}>;

type SheetSensitivityProps = Readonly<{
  playerName: string;
  sections: readonly SensitivitySectionView[];
  zone: string;
}>;

/** The glossary terms whose first label on the block opens their definition (IHM-15). */
type ShownTerm = 'range' | 'verdict' | 'generalTrend' | 'fragileVerdict';

/** Whether a term's label was shown before: false the first time, true after (IHM-15, CL-IHM-26). */
type IsShownBefore = (term: ShownTerm) => boolean;

type FigureVerdict = ComponentProps<typeof Verdict>['verdict'];

const INCONCLUSIVE: FigureVerdict = { level: 'inconclusive', direction: null };

const LEVEL_WORDS = {
  inconclusive: 'sensitivity.inconclusive',
  possible: 'sensitivity.possible',
  probable: 'sensitivity.probable',
} as const satisfies Record<SheetSnapshot['verdictLevel'], SentenceKey>;

const DIRECTION_WORDS = {
  increase: 'sensitivity.increase',
  decrease: 'sensitivity.decrease',
} as const satisfies Record<NonNullable<SheetSnapshot['verdictDirection']>, SentenceKey>;

// The direction of the effect in full, a decrease with the same words as an increase (ALE-10, H-04).
const DIRECTION_SENTENCES = {
  increase: 'alerts.playedAboveAverage',
  decrease: 'alerts.playedBelowAverage',
} as const satisfies Record<NonNullable<SheetSnapshot['verdictDirection']>, SentenceKey>;

function firstLabels(): IsShownBefore {
  const shown = new Set<ShownTerm>();
  return (term) => {
    const isShownBefore = shown.has(term);
    shown.add(term);
    return isShownBefore;
  };
}

/** A frozen verdict: inconclusive, or its level with its direction (SEN-23, SEN-24). */
export function frozenVerdict({ verdictLevel, verdictDirection }: SheetSnapshot): FigureVerdict {
  if (verdictLevel === 'inconclusive') {
    return INCONCLUSIVE;
  }
  if (verdictDirection === null) {
    throw new Error('A conclusive verdict always has a direction.');
  }
  return { level: verdictLevel, direction: verdictDirection };
}

/**
 * "Inconclusive for this player (k valid cases of the n needed)" for a profile with fewer
 * valid cases than the threshold its calculation applied, none for one that reaches it
 * (ALE-12, SEN-31).
 */
function belowThresholdText({ validCount, validCaseThreshold }: SheetSnapshot): string | null {
  return validCaseThreshold === null || validCount >= validCaseThreshold
    ? null
    : sentence('sensitivity.inconclusiveForPlayer', {
        k: formatCount(validCount),
        n: formatCount(validCaseThreshold),
      });
}

/** The mean gap with its sign, range and valid cases, none while the values have none (SEN-38, CL-SEN-15). */
function meanGapOf(snapshot: SheetSnapshot, isShownBefore: IsShownBefore): ReactNode {
  const { meanGap, rangeLow, rangeHigh, validCount } = snapshot;
  return meanGap === null || rangeLow === null || rangeHigh === null ? null : (
    <MeanGap
      meanGap={meanGap}
      rangeLow={rangeLow}
      rangeHigh={rangeHigh}
      validCount={validCount}
      plain={isShownBefore('range')}
    />
  );
}

function verdictFigure(snapshot: SheetSnapshot, isShownBefore: IsShownBefore): ReactNode {
  return (
    <Verdict
      verdict={frozenVerdict(snapshot)}
      confidence={snapshot.profileConfidence}
      validCount={snapshot.validCount}
      plain={isShownBefore('verdict')}
    />
  );
}

/** The valid cases split historical and tracked (IHM-46). */
function originsOf({ historicalCount, trackedCount }: SheetSnapshot): ReactNode {
  return historicalCount === null || trackedCount === null ? null : (
    <OriginBreakdown historical={historicalCount} tracked={trackedCount} />
  );
}

/**
 * The player's own verdict: mean gap, valid cases by origin, excluded cases, verdict with its
 * confidence and the fragile mark (ALE-09, ALE-10).
 */
function ownVerdict(
  profile: SheetSnapshot,
  facts: ProfileFacts,
  isShownBefore: IsShownBefore,
): ReactNode {
  return (
    <>
      {meanGapOf(profile, isShownBefore)}
      {originsOf(profile)}
      {excludedOf(profile, facts)}
      {verdictFigure(profile, isShownBefore)}
      {profile.fragile === true && (
        <p className="text-sm font-medium">
          <GlossaryTerm term="fragileVerdict" plain={isShownBefore('fragileVerdict')} />
        </p>
      )}
    </>
  );
}

/** The direction in full, or the sentence that says the past cases do not show a reaction (ALE-10, ALE-13). */
function directionText({ verdictDirection }: SheetSnapshot, playerName: string): string {
  return verdictDirection === null
    ? sentence('alerts.noReactionShown', { player: playerName })
    : sentence(DIRECTION_SENTENCES[verdictDirection], { player: playerName });
}

/** The trend benchmark in one line after a profile with its own verdict (ALE-11, H-ALE-05). */
function benchmarkOf(trend: SheetSnapshot, isShownBefore: IsShownBefore): ReactNode {
  const { meanGap, rangeLow, rangeHigh, playerCount, verdictLevel, verdictDirection } = trend;
  const level = sentence(LEVEL_WORDS[verdictLevel]);
  return (
    <p className="flex flex-wrap items-baseline gap-x-2 text-sm">
      <span className="font-medium">
        <GlossaryTerm term="generalTrend" plain={isShownBefore('generalTrend')} />
      </span>
      {meanGap !== null && <span className="tabular-nums">{formatGap(meanGap)}</span>}
      <span>{sentence('sensitivity.validCaseCount', { k: formatCount(trend.validCount) })}</span>
      {playerCount !== null && (
        <span>
          {sentence('sensitivity.distinctPlayers')} {formatCount(playerCount)}
        </span>
      )}
      {rangeLow !== null && rangeHigh !== null && (
        <span>
          <GlossaryTerm term="plausibleRange" plain />{' '}
          {sentence('sensitivity.rangeBounds', {
            low: formatGap(rangeLow),
            high: formatGap(rangeHigh),
          })}
        </span>
      )}
      <span>
        <GlossaryTerm term="verdict" plain />{' '}
        {verdictDirection === null
          ? level
          : sentence('sensitivity.levelAndDirection', {
              level,
              direction: sentence(DIRECTION_WORDS[verdictDirection]),
            })}
      </span>
    </p>
  );
}

/**
 * The general trend first, under the title that says it does not describe the player: its
 * mean gap with its range, valid cases, players, verdict and confidence (ALE-12, ALE-14,
 * SEN-28, SEN-30, D-11).
 */
function trendFirst(trend: SheetSnapshot, isShownBefore: IsShownBefore): ReactNode {
  return (
    <div className="flex flex-col gap-1 rounded-lg border border-line p-3">
      <h4 className="font-semibold first-letter:uppercase">
        {sentence('sensitivity.generalTrendTitle')}
      </h4>
      {meanGapOf(trend, isShownBefore)}
      {trend.playerCount !== null && (
        <Line label={sentence('sensitivity.distinctPlayers')}>
          {formatCount(trend.playerCount)}
        </Line>
      )}
      {verdictFigure(trend, isShownBefore)}
      <p className="text-sm text-ink-muted">{sentence('sensitivity.generalTrendReminder')}</p>
    </div>
  );
}

/** The player's values second, marked indicative, with their count and range (ALE-12, H-ALE-04). */
function indicativeOf(profile: SheetSnapshot, isShownBefore: IsShownBefore): ReactNode {
  const gap = meanGapOf(profile, isShownBefore);
  return gap === null ? null : (
    <div className="flex flex-col gap-1">
      <p className="font-semibold first-letter:uppercase">{sentence('notifications.indicative')}</p>
      {gap}
      {originsOf(profile)}
    </div>
  );
}

/** The mentions of a section: profile being computed, a notice, type not covered, and a profile changed since issue with the link to it (ALE-05, ALE-14, ALE-19). */
function noticesOf(section: SensitivitySectionView['section']): ReactNode {
  return (
    <>
      {section.profileState === 'pending' && (
        <StatusPill label={valueLabel('ProfileSnapshotState', 'pending')} tone="info" />
      )}
      {section.profileStatusNotice !== null && (
        <StatusPill
          label={valueLabel('ProfileStatusNotice', section.profileStatusNotice)}
          tone="info"
        />
      )}
      {section.typeNotCovered && (
        <p className="font-medium first-letter:uppercase">
          {sentence('sensitivity.typeNotCovered')}
        </p>
      )}
      {section.profileChangedSinceIssue && (
        <div className="flex flex-wrap items-center gap-2">
          <StatusPill label={sentence('alerts.profileChangedSinceIssue')} tone="info" />
          <LinkButton
            href={section.currentProfileLink}
            label={sentence('sensitivity.openProfile', { type: section.eventTypeName })}
          />
        </div>
      )}
    </>
  );
}

type SectionProps = Readonly<{
  view: SensitivitySectionView;
  playerName: string;
  zone: string;
  isShownBefore: IsShownBefore;
}>;

/**
 * One section: its mentions, then the player's own verdict with the trend benchmark after
 * it, or, below the case threshold or for a type not covered, "inconclusive for this
 * player", the general trend first and his values second (ALE-09 to ALE-14, SEN-31).
 */
function SectionSensitivity({ view, playerName, zone, isShownBefore }: SectionProps): ReactNode {
  const { section, facts } = view;
  const { profile, trend } = section;
  const belowText = profile === null ? null : belowThresholdText(profile);
  const hasOwnVerdict = profile !== null && !section.typeNotCovered && belowText === null;
  return (
    <section aria-label={section.eventTypeName} className="flex flex-col gap-2">
      <h3 className="font-semibold">{section.eventTypeName}</h3>
      {noticesOf(section)}
      {hasOwnVerdict ? (
        <>
          {ownVerdict(profile, facts, isShownBefore)}
          <p className="first-letter:uppercase">{directionText(profile, playerName)}</p>
          {profileFacts(profile, facts, zone)}
          {trend !== null && benchmarkOf(trend, isShownBefore)}
        </>
      ) : (
        <>
          {belowText !== null && (
            <p className="font-semibold first-letter:uppercase">{belowText}</p>
          )}
          {trend !== null && trendFirst(trend, isShownBefore)}
          {profile !== null && indicativeOf(profile, isShownBefore)}
          {profile !== null && profileFacts(profile, facts, zone)}
        </>
      )}
    </section>
  );
}

/**
 * The player's sensitivity to each type of the sheet, as frozen when it entered the sheet
 * (ALE-09 to ALE-14, ALE-19): the first label of each term opens its definition, the
 * later ones are plain (IHM-15).
 */
export function SheetSensitivity({ playerName, sections, zone }: SheetSensitivityProps): ReactNode {
  const isShownBefore = firstLabels();
  return (
    <Card title={sentence('alerts.sensitivityHeading')}>
      {sections.map((view) => (
        <SectionSensitivity
          key={view.section.id}
          view={view}
          playerName={playerName}
          zone={zone}
          isShownBefore={isShownBefore}
        />
      ))}
    </Card>
  );
}

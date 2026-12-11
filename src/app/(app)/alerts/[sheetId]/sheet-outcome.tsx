import { paths } from '@/lib/navigation';
import { formatGameTime, formatInstant } from '@/lib/time';
import {
  Badge,
  Card,
  DefinitionList,
  GlossaryTerm,
  LinkButton,
  MeanGap,
  OriginBreakdown,
  StatusPill,
  Verdict,
} from '@/lib/ui';
import { formatCount, formatGap, formatIndex, label, sentence, valueLabel } from '@/lib/wording';

import { frozenVerdict } from './sheet-sensitivity';

import type { SheetOutcome, SheetSnapshot } from '@/lib/alerts';
import type { CaseDetail } from '@/lib/sensitivity';
import type { Forecast } from '@/lib/stats-engine';
import type { TrackedCase } from '@/lib/tracking';
import type { DefinitionItem } from '@/lib/ui';
import type { DefinedTerm, SentenceKey } from '@/lib/wording';
import type { ReactNode } from 'react';

/**
 * An outcome as the screen composes it (ALE-27, CL-ALE-12, C-43): the sheet's outcome, the
 * live case of `getCase` of `@/lib/sensitivity`, and its tracked case of `trackedCase` of
 * `@/lib/tracking`, each null when the event has none.
 */
export type OutcomeView = Readonly<{
  outcome: Pick<SheetOutcome, 'eventId' | 'caseId' | 'recordedAt' | 'profileAfter'>;
  caseDetail: Pick<
    CaseDetail,
    | 'measuredGame'
    | 'performanceIndex'
    | 'baseline'
    | 'normalizedGap'
    | 'gapStatus'
    | 'status'
    | 'statusReason'
    | 'criteria'
    | 'decisions'
  > | null;
  trackedCase: Pick<
    TrackedCase,
    'category' | 'categoryHistory' | 'forecast' | 'recordingTiming'
  > | null;
}>;

type SheetOutcomeProps = Readonly<{ outcomes: readonly OutcomeView[]; zone: string }>;

type CaseFacts = NonNullable<OutcomeView['caseDetail']>;
type TrackedFacts = NonNullable<OutcomeView['trackedCase']>;

/** The label of a glossary term: its first one on the block opens its definition (IHM-15). */
type TermLabel = (term: DefinedTerm) => ReactNode;

const LEVEL_WORDS = {
  possible: 'sensitivity.possible',
  probable: 'sensitivity.probable',
} as const satisfies Record<Forecast['level'], SentenceKey>;

const DIRECTION_WORDS = {
  increase: 'sensitivity.increase',
  decrease: 'sensitivity.decrease',
} as const satisfies Record<Forecast['direction'], SentenceKey>;

function termLabels(): TermLabel {
  const shown = new Set<DefinedTerm>();
  return (term) => {
    const isPlain = shown.has(term);
    shown.add(term);
    return <GlossaryTerm term={term} plain={isPlain} />;
  };
}

/** A fact under a glossary term, keyed by the term. */
const termFact = (term: DefinedTerm, labelOf: TermLabel, details: ReactNode): DefinitionItem => ({
  key: term,
  term: labelOf(term),
  details,
});

/** Several values of one fact, side by side, wrapping. */
function Values({ children }: Readonly<{ children: ReactNode }>): ReactNode {
  return <span className="flex flex-wrap items-baseline gap-x-2">{children}</span>;
}

/** The measured game, its date in the owner's zone and its opponent (ALE-27, IHM-14). */
function measuredGameFacts(
  { measuredGame }: CaseFacts,
  zone: string,
  labelOf: TermLabel,
): readonly DefinitionItem[] {
  if (measuredGame === null) {
    return [];
  }
  const { opponent } = measuredGame;
  return [
    termFact(
      'measuredGame',
      labelOf,
      <Values>
        <span>{formatGameTime(measuredGame, zone, 'full')}</span>
        {opponent !== null && (
          <span>
            {sentence('sensitivity.againstTeam', {
              location: opponent.location,
              name: opponent.name,
            })}
          </span>
        )}
      </Values>,
    ),
  ];
}

/** The index, the season baseline and the gap, each marked provisional while it is (ALE-27, CL-ALE-12). */
function measureFacts(detail: CaseFacts, labelOf: TermLabel): readonly DefinitionItem[] {
  const { performanceIndex, baseline, normalizedGap, gapStatus } = detail;
  const { mean, standardDeviation, status } = baseline;
  return [
    ...(performanceIndex === null
      ? []
      : [termFact('performanceIndex', labelOf, formatIndex(performanceIndex))]),
    ...(mean === null || standardDeviation === null
      ? []
      : [
          termFact(
            'seasonBaseline',
            labelOf,
            <Values>
              <span>
                {sentence('sensitivity.seasonMean')} {formatIndex(mean)}
              </span>
              <span>
                {sentence('sensitivity.seasonStandardDeviation')} {formatIndex(standardDeviation)}
              </span>
              {status !== null && <span>{label('SeasonBaselineStatus', status)}</span>}
            </Values>,
          ),
        ]),
    ...(normalizedGap === null
      ? []
      : [
          termFact(
            'normalizedGap',
            labelOf,
            <Values>
              <span className="tabular-nums">{formatGap(normalizedGap)}</span>
              {gapStatus !== null && <span>{label('GapStatus', gapStatus)}</span>}
            </Values>,
          ),
        ]),
  ];
}

/**
 * Why the case is not measured: its reason, or for an excluded case its criteria, the
 * owner's with the reason of his latest decision (SEN-11 to SEN-17, ALE-27).
 */
function reasonsOf({ statusReason, criteria, decisions }: CaseFacts): readonly string[] {
  const manualReason = decisions.at(-1)?.exclusionReason ?? null;
  return [
    ...(statusReason === null ? [] : [valueLabel('CaseStatusReason', statusReason)]),
    ...criteria.flatMap(({ criterion }) => [
      valueLabel('DoubtfulCaseCriterion', criterion),
      ...(criterion === 'manual' && manualReason !== null
        ? [valueLabel('ManualExclusionReason', manualReason)]
        : []),
    ]),
  ];
}

function statusFact(detail: CaseFacts): DefinitionItem {
  return {
    term: sentence('sensitivity.caseStatus'),
    details: (
      <Values>
        <span className="font-medium">{label('CaseStatus', detail.status)}</span>
        {reasonsOf(detail).map((reason) => (
          <span key={reason}>{reason}</span>
        ))}
      </Values>
    ),
  };
}

/** The category, marked provisional while the gap of its last change is, with the reminder that one case proves nothing (SUI-22, ALE-27, CL-ALE-12). */
function categoryFacts(
  { category, categoryHistory }: TrackedFacts,
  labelOf: TermLabel,
): readonly DefinitionItem[] {
  if (category === null) {
    return [];
  }
  const isProvisional = categoryHistory.at(-1)?.gapStatus === 'provisional';
  return [
    termFact(
      'caseCategory',
      labelOf,
      <Values>
        <StatusPill label={valueLabel('CaseCategory', category)} />
        {isProvisional && <Badge label={label('GapStatus', 'provisional')} />}
        <span>{sentence('notifications.oneCaseAlone')}</span>
      </Values>,
    ),
  ];
}

/**
 * The frozen or late forecast the case was qualified against, with its source, level,
 * direction, announced gap and cases; "No forecast" when none was in force; nothing while
 * none is frozen (SUI-09, SUI-10, ALE-27, CL-ALE-08, C-41).
 */
function forecastFacts({ forecast }: TrackedFacts, labelOf: TermLabel): readonly DefinitionItem[] {
  if (forecast === null) {
    return [];
  }
  if (forecast.state === 'none') {
    return [termFact('frozenForecast', labelOf, valueLabel('ForecastState', 'none'))];
  }
  const { source, level, direction, announcedMeanGap, caseCount } = forecast.forecast;
  return [
    termFact(
      forecast.state === 'frozen' ? 'frozenForecast' : 'lateForecast',
      labelOf,
      <Values>
        <span className="font-medium">{valueLabel('ForecastSource', source)}</span>
        <span>
          {sentence('sensitivity.levelAndDirection', {
            level: sentence(LEVEL_WORDS[level]),
            direction: sentence(DIRECTION_WORDS[direction]),
          })}
        </span>
        <span className="tabular-nums">{formatGap(announcedMeanGap)}</span>
        <span>{sentence('sensitivity.validCaseCount', { k: formatCount(caseCount) })}</span>
      </Values>,
    ),
  ];
}

/** Whether the case was recorded in time, or after tip-off, when it does not count as a test (SUI-06, SUI-19). */
function recordingFacts({ recordingTiming }: TrackedFacts): readonly DefinitionItem[] {
  if (recordingTiming === null) {
    return [];
  }
  return [
    {
      term: sentence('tracking.trackedRecording'),
      details:
        recordingTiming === 'recorded_after_tip_off'
          ? sentence('notifications.recordedAfterTipOff')
          : valueLabel('RecordingTiming', recordingTiming),
    },
  ];
}

/** The profile values right after the case entered them, frozen at closure (ALE-27, CL-ALE-12). */
function profileAfterFacts(
  profile: SheetSnapshot | null,
  labelOf: TermLabel,
): readonly DefinitionItem[] {
  if (profile === null) {
    return [];
  }
  const { meanGap, rangeLow, rangeHigh, historicalCount, trackedCount } = profile;
  return [
    termFact(
      'sensitivityProfile',
      labelOf,
      <span className="flex flex-col gap-1">
        {meanGap !== null && rangeLow !== null && rangeHigh !== null && (
          <MeanGap
            meanGap={meanGap}
            rangeLow={rangeLow}
            rangeHigh={rangeHigh}
            validCount={profile.validCount}
            plain
          />
        )}
        {historicalCount !== null && trackedCount !== null && (
          <OriginBreakdown historical={historicalCount} tracked={trackedCount} />
        )}
        <Verdict
          verdict={frozenVerdict(profile)}
          confidence={profile.profileConfidence}
          validCount={profile.validCount}
          plain
        />
      </span>,
    ),
  ];
}

/** One outcome: its closure, the case's live values, its tracking, and the profile after it (ALE-27). */
function OutcomeItem({
  view,
  zone,
  labelOf,
}: Readonly<{ view: OutcomeView; zone: string; labelOf: TermLabel }>): ReactNode {
  const { outcome, caseDetail, trackedCase } = view;
  const items: readonly DefinitionItem[] = [
    ...(caseDetail === null
      ? []
      : [
          ...measuredGameFacts(caseDetail, zone, labelOf),
          ...measureFacts(caseDetail, labelOf),
          statusFact(caseDetail),
        ]),
    ...(trackedCase === null
      ? []
      : [
          ...categoryFacts(trackedCase, labelOf),
          ...forecastFacts(trackedCase, labelOf),
          ...recordingFacts(trackedCase),
        ]),
    ...profileAfterFacts(outcome.profileAfter, labelOf),
  ];
  return (
    <li className="flex flex-col gap-2">
      <h3 className="font-semibold">{formatInstant(outcome.recordedAt, zone, 'full')}</h3>
      <DefinitionList items={items} />
      {outcome.caseId !== null && (
        <LinkButton href={paths.case(outcome.caseId)} label={sentence('alerts.openCase')} />
      )}
    </li>
  );
}

/**
 * The outcome block of an alert sheet, one outcome per case (ALE-27, CL-ALE-08, CL-ALE-12):
 * the measured game with its date and opponent, the index, the season baseline and the gap
 * as they stand, marked provisional while they are, the case status with its reason or
 * criteria, the category with the reminder that one case proves nothing, the frozen or
 * late forecast with its source, the recording timing, the profile after the case, and the
 * link to the case for the rest. None while the sheet has no outcome.
 */
export function SheetOutcomeBlock({ outcomes, zone }: SheetOutcomeProps): ReactNode {
  const labelOf = termLabels();
  return outcomes.length === 0 ? null : (
    <Card title={sentence('alerts.outcome')}>
      <ul className="flex flex-col gap-4">
        {outcomes.map((view) => (
          <OutcomeItem key={view.outcome.eventId} view={view} zone={zone} labelOf={labelOf} />
        ))}
      </ul>
    </Card>
  );
}

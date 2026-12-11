import { formatInstant, toEpochMs } from '@/lib/time';
import { Card, Direction, GlossaryTerm, StatusPill } from '@/lib/ui';
import { formatCount, formatGap, label, sentence, valueLabel } from '@/lib/wording';

import { Facts, Part, TermHeading, TermSubheading } from './case-block-facts';

import type { Fact } from './case-block-facts';
import type { Forecast } from '@/lib/stats-engine';
import type { TrackedCase } from '@/lib/tracking';
import type { SentenceKey } from '@/lib/wording';
import type { ReactNode } from 'react';

type TrackingForecastProps = Readonly<{
  tracked: Pick<TrackedCase, 'status' | 'forecast' | 'forecastVersions'>;
  zone: string;
}>;

const LEVEL_WORDS = {
  possible: 'sensitivity.possible',
  probable: 'sensitivity.probable',
} as const satisfies Record<Forecast['level'], SentenceKey>;

const DIRECTION_WORDS = {
  increase: 'sensitivity.increase',
  decrease: 'sensitivity.decrease',
} as const satisfies Record<Forecast['direction'], SentenceKey>;

const CONFIDENCE_WORDS = {
  low: 'sensitivity.lowConfidence',
  medium: 'sensitivity.mediumConfidence',
  high: 'sensitivity.highConfidence',
} as const satisfies Record<Forecast['profileConfidence'], SentenceKey>;

/** The facts of a forecast: its source, level, direction, announced gap, case count and profile confidence (SUI-08, SUI-09, SEN-38). */
function forecastFacts(forecast: Forecast): readonly Fact[] {
  return [
    {
      key: 'source',
      term: sentence('tracking.forecastSource'),
      details: valueLabel('ForecastSource', forecast.source),
    },
    {
      key: 'level',
      term: sentence('tracking.forecastLevel'),
      details: sentence(LEVEL_WORDS[forecast.level]),
    },
    {
      key: 'direction',
      term: sentence('tracking.forecastDirection'),
      details: <Direction direction={forecast.direction} />,
    },
    {
      key: 'gap',
      term: sentence('tracking.announcedGap'),
      details: formatGap(forecast.announcedMeanGap),
    },
    {
      key: 'cases',
      term: sentence('tracking.forecastCases'),
      details: sentence('sensitivity.validCaseCount', { k: formatCount(forecast.caseCount) }),
    },
    {
      key: 'confidence',
      term: <GlossaryTerm term="profileConfidence" />,
      details: sentence(CONFIDENCE_WORDS[forecast.profileConfidence]),
    },
  ];
}

/** One stored version of the forecast: from when it was in force, and the forecast on a few short lines, or "No forecast" (SUI-09, CL-SUI-03). */
function versionFact(version: TrackedCase['forecastVersions'][number], zone: string): Fact {
  const { forecast } = version;
  return {
    key: String(version.id),
    term: formatInstant(toEpochMs(version.effectiveAt), zone, 'short'),
    details:
      forecast === null ? (
        valueLabel('ForecastState', 'none')
      ) : (
        <>
          <span className="font-medium">{valueLabel('ForecastSource', forecast.source)}</span>
          <span>
            {sentence('sensitivity.levelAndDirection', {
              level: sentence(LEVEL_WORDS[forecast.level]),
              direction: sentence(DIRECTION_WORDS[forecast.direction]),
            })}
          </span>
          <span>
            {sentence('tracking.announcedGap')} {formatGap(forecast.announcedMeanGap)}
          </span>
          <span>
            {sentence('sensitivity.validCaseCount', { k: formatCount(forecast.caseCount) })}
          </span>
          <span>
            <GlossaryTerm term="profileConfidence" plain />{' '}
            {sentence(CONFIDENCE_WORDS[forecast.profileConfidence])}
          </span>
        </>
      ),
  };
}

/**
 * The forecast part of the tracking of a case (SUI-08 to SUI-10, CL-SUI-18, IHM-50): while
 * the case awaits its game, with no forecast chosen yet, only the case status, never a
 * level, a direction or a gap beside a game to come; once the forecast is frozen or late,
 * it with its source, level, direction, announced gap, case count and confidence, and the
 * timestamped versions it was chosen from; a stored "No forecast" as its label. A case in
 * any other status that has no forecast shows nothing of one.
 */
export function TrackingForecast({ tracked, zone }: TrackingForecastProps): ReactNode {
  const { forecast, forecastVersions, status } = tracked;
  if (forecast === null) {
    return status === 'awaiting_game' ? (
      <Part name={label('CaseStatus', status)}>
        <Card>
          <StatusPill label={label('CaseStatus', status)} />
        </Card>
      </Part>
    ) : null;
  }
  if (forecast.state === 'none') {
    return (
      <Part name={valueLabel('ForecastState', 'none')}>
        <Card>
          <StatusPill label={valueLabel('ForecastState', 'none')} />
        </Card>
      </Part>
    );
  }
  return (
    <Part name={valueLabel('ForecastState', forecast.state)}>
      <Card>
        <TermHeading>
          <GlossaryTerm term={forecast.state === 'frozen' ? 'frozenForecast' : 'lateForecast'} />
        </TermHeading>
        <Facts facts={forecastFacts(forecast.forecast)} />
        {forecastVersions.length > 0 && (
          <>
            <TermSubheading>{sentence('tracking.forecastVersions')}</TermSubheading>
            <Facts facts={forecastVersions.map((version) => versionFact(version, zone))} />
          </>
        )}
      </Card>
    </Part>
  );
}

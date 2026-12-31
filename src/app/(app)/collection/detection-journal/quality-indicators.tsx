import { useId } from 'react';

import { Card, DefinitionList, EmptyState, GlossaryTerm, Table } from '@/lib/ui';
import { formatCount, formatShare, sentence, valueLabel } from '@/lib/wording';

import type { PeriodIndicators } from './queries';
import type { BandDismissals, ModelIndicators } from '@/lib/detection';
import type { DatePeriod } from '@/lib/time';
import type { TableRow } from '@/lib/ui';
import type { ReactNode } from 'react';

// The columns of the dismissal rate by band (DET-25).
const BAND_COLUMNS = [
  { key: 'band', header: sentence('detection.band') },
  { key: 'origin', header: sentence('detection.bandOrigin') },
  { key: 'rate', header: sentence('detection.dismissalRate') },
];

/** The title of a model's block: the stored model taken whole (A-8), or the owner's own classifications (CL-DET-07). */
function modelTitle(modelId: string | null): string {
  return modelId === null
    ? sentence('detection.ownClassifications')
    : sentence('detection.modelIndicators', { model: modelId });
}

/** The dismissals of a model, one line per reason with its counts before and after tip-off (CL-DET-15). */
function Dismissals({ row }: Readonly<{ row: ModelIndicators }>): ReactNode {
  if (row.dismissals.length === 0) {
    return formatCount(0);
  }
  return (
    <ul className="flex flex-col gap-1">
      {row.dismissals.map((dismissal) => (
        <li key={dismissal.reason}>
          {sentence('detection.dismissalsByTipOff', {
            reason: valueLabel('DismissalReason', dismissal.reason),
            before: formatCount(dismissal.beforeTipOff),
            after: formatCount(dismissal.afterTipOff),
          })}
        </li>
      ))}
    </ul>
  );
}

/**
 * The indicators of one model over the period (DET-56, CA-DET-33): events detected,
 * dismissed by reason before or after tip-off, corrected, rescued, and proposals
 * submitted, in a region named as its title; the first block's labels open the definitions
 * of their terms (IHM-15).
 */
function ModelBlock({
  row,
  isFirst,
}: Readonly<{ row: ModelIndicators; isFirst: boolean }>): ReactNode {
  const title = modelTitle(row.modelId);
  return (
    <section aria-label={title}>
      <Card title={title} headingLevel="h3">
        <DefinitionList
          items={[
            {
              key: 'detected',
              term: (
                <GlossaryTerm
                  term="detectedEvent"
                  label={sentence('interface.detectedEvents')}
                  plain={!isFirst}
                />
              ),
              details: formatCount(row.eventsDetected),
            },
            {
              key: 'dismissed',
              term: (
                <GlossaryTerm
                  term="dismissal"
                  label={sentence('detection.dismissals')}
                  plain={!isFirst}
                />
              ),
              details: <Dismissals row={row} />,
            },
            { term: sentence('detection.corrected'), details: formatCount(row.corrections) },
            { term: sentence('detection.rescued'), details: formatCount(row.rescues) },
            {
              term: sentence('detection.proposalsSubmitted'),
              details: formatCount(row.proposalsSubmitted),
            },
          ]}
        />
      </Card>
    </section>
  );
}

/** One band's row: its bounds and origin, and its dismissed share with the two counts it comes from (DET-25, CL-DET-07). */
function bandRow(row: BandDismissals): TableRow {
  const { band } = row;
  return {
    key: band === null ? 'user' : String(band.from),
    cells: {
      band:
        band === null
          ? sentence('detection.noDetectionConfidence')
          : sentence('detection.bandBounds', {
              from: formatCount(band.from),
              to: formatCount(band.to),
            }),
      origin: valueLabel('ClassificationOrigin', band === null ? 'user' : 'model'),
      rate: sentence('detection.bandDismissals', {
        share: formatShare(row.dismissed, row.events),
        dismissed: formatCount(row.dismissed),
        events: formatCount(row.events),
      }),
    },
  };
}

/**
 * The share of dismissed events per band of detection confidence, the bands holding an
 * event and the user-origin row, each with its counts, under the label of that confidence:
 * the model's self-assessment, not a probability (DET-25, CL-DET-24).
 */
function BandBlock({ bands }: Readonly<{ bands: readonly BandDismissals[] }>): ReactNode {
  const headingId = useId();
  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-3">
      <h3 id={headingId} className="text-lg leading-snug font-semibold">
        {sentence('detection.dismissalRateByBand')}
      </h3>
      <DefinitionList
        items={[
          {
            key: 'confidence',
            term: <GlossaryTerm term="detectionConfidence" />,
            details: sentence('detection.detectionConfidenceLabel'),
          },
        ]}
      />
      {bands.length === 0 ? (
        <EmptyState
          title={sentence('detection.noBand')}
          reason={sentence('detection.noBandInPeriod')}
          headingLevel="h4"
        />
      ) : (
        <Table
          caption={sentence('detection.dismissalRateByBand')}
          columns={BAND_COLUMNS}
          rows={bands.map((row) => bandRow(row))}
        />
      )}
    </section>
  );
}

/**
 * Why no indicator is computed yet: the day of the period that is missing when one alone
 * applies, else that no period is chosen (DET-56, IHM-56).
 */
function MissingPeriod({ period }: Readonly<{ period: DatePeriod }>): ReactNode {
  let title = sentence('detection.noPeriodChosen');
  let reason = sentence('detection.indicatorsNeedPeriod');
  if (period.from !== null && period.to === null) {
    title = sentence('detection.noLastDayChosen');
    reason = sentence('detection.indicatorsNeedLastDay');
  } else if (period.from === null && period.to !== null) {
    title = sentence('detection.noFirstDayChosen');
    reason = sentence('detection.indicatorsNeedFirstDay');
  }
  return <EmptyState title={title} reason={reason} headingLevel="h3" />;
}

/**
 * The quality indicators of the period the owner chose (DET-56, DET-25, CA-DET-33): one
 * block per model, the owner's own classifications last, then the dismissal rate by band;
 * until both days of the period are chosen, an empty state that says which to choose
 * (IHM-56). `period` is the period that applies.
 */
export function QualityIndicators({
  indicators,
  period,
}: Readonly<{ indicators: PeriodIndicators | null; period: DatePeriod }>): ReactNode {
  const headingId = useId();
  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-4">
      <h2 id={headingId} className="text-xl leading-snug font-semibold">
        {sentence('detection.qualityIndicators')}
      </h2>
      {indicators === null ? (
        <MissingPeriod period={period} />
      ) : (
        <>
          {indicators.models.length === 0 ? (
            <EmptyState
              title={sentence('detection.noIndicator')}
              reason={sentence('detection.noIndicatorInPeriod')}
              headingLevel="h3"
            />
          ) : (
            indicators.models.map((row, index) => (
              <ModelBlock key={row.modelId ?? ''} row={row} isFirst={index === 0} />
            ))
          )}
          <BandBlock bands={indicators.bands} />
        </>
      )}
    </section>
  );
}

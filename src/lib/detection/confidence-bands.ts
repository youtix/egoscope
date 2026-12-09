// The dismissal rate per band of detection confidence (DET-25, DET-56, CL-DET-24, CL-DET-07):
// derived at each read from the events created in a period.
import 'server-only';

import { and, count, eq, gte, lt } from 'drizzle-orm';

import { events } from '@/lib/db';
import { getParam } from '@/lib/params';

import type { DetectionPeriod } from './runs';
import type { Database, Transaction } from '@/lib/db';

type Executor = Database | Transaction;

// The scale of the detection confidence, whose last band holds its top value (CL-DET-24).
const MAX_CONFIDENCE = 100;

/** A band of detection confidence, both ends included: 0–9, 10–19 … 90–100 at the default width (CL-DET-24). */
export type ConfidenceBand = Readonly<{ from: number; to: number }>;

/**
 * The events of one band, how many of them are dismissed and their share; the band is
 * `null` for the user-origin row, the events that no model gave a confidence (CL-DET-07).
 */
export type BandDismissals = Readonly<{
  band: ConfidenceBand | null;
  events: number;
  dismissed: number;
  dismissalRate: number;
}>;

/** The first value of the band that holds `confidence`: the last band takes the top value of the scale. */
const bandStart = (confidence: number, width: number): number =>
  Math.min(Math.floor(confidence / width), Math.ceil(MAX_CONFIDENCE / width) - 1) * width;

const bandFrom = (from: number, width: number): ConfidenceBand => ({
  from,
  to: from + width >= MAX_CONFIDENCE ? MAX_CONFIDENCE : from + width - 1,
});

/**
 * The share of dismissed events per band of detection confidence, over the events created
 * in the period (DET-25, DET-56, CL-DET-24): the bands of `detection.confidenceBandWidth`
 * points, only those holding an event, from the lowest, then one user-origin row for the
 * events without a model confidence (CL-DET-07). The confidence is the model's
 * self-assessment, not a probability (DET-25).
 */
export async function dismissalRateByBand(
  db: Executor,
  period: DetectionPeriod,
): Promise<readonly BandDismissals[]> {
  const width = await getParam(db, 'detection.confidenceBandWidth');
  const [createdFrom, createdBefore] = [new Date(period.from), new Date(period.to)];
  const rows = await db
    .select({
      confidence: events.detectionConfidence,
      status: events.detectedStatus,
      total: count(),
    })
    .from(events)
    .where(
      and(
        eq(events.origin, 'detected'),
        gte(events.createdAt, createdFrom),
        lt(events.createdAt, createdBefore),
      ),
    )
    .groupBy(events.detectionConfidence, events.detectedStatus);
  type Tally = { events: number; dismissed: number };
  type BandedTally = readonly [from: number, tally: Tally];
  const bands = new Map<number | null, Tally>();
  for (const { confidence, status, total } of rows) {
    const key = confidence === null ? null : bandStart(confidence, width);
    const sofar = bands.get(key) ?? { events: 0, dismissed: 0 };
    bands.set(key, {
      events: sofar.events + total,
      dismissed: sofar.dismissed + (status === 'dismissed' ? total : 0),
    });
  }
  const entries = [...bands];
  const banded = entries
    .filter((entry): entry is BandedTally => entry[0] !== null)
    .toSorted(([first], [second]) => first - second);
  const userOrigin = entries.filter(([from]) => from === null);
  return [...banded, ...userOrigin].map(([from, tally]) => ({
    band: from === null ? null : bandFrom(from, width),
    ...tally,
    dismissalRate: tally.dismissed / tally.events,
  }));
}

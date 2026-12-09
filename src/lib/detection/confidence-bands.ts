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
 * `null` for the user-origin row, the events that the owner classified (CL-DET-07).
 */
export type BandDismissals = Readonly<{
  band: ConfidenceBand | null;
  events: number;
  dismissed: number;
  dismissalRate: number;
}>;

type Tally = Readonly<{ events: number; dismissed: number }>;

const NONE: Tally = { events: 0, dismissed: 0 };

const added = (sofar: Tally, total: number, isDismissed: boolean): Tally => ({
  events: sofar.events + total,
  dismissed: sofar.dismissed + (isDismissed ? total : 0),
});

/** The first value of the band that holds `confidence`: the last band takes the top value of the scale. */
const bandStart = (confidence: number, width: number): number =>
  Math.min(Math.floor(confidence / width), Math.ceil(MAX_CONFIDENCE / width) - 1) * width;

const bandFrom = (from: number, width: number): ConfidenceBand => ({
  from,
  to: from + width >= MAX_CONFIDENCE ? MAX_CONFIDENCE : from + width - 1,
});

const rowOf = (band: ConfidenceBand | null, tally: Tally): BandDismissals => ({
  band,
  ...tally,
  dismissalRate: tally.dismissed / tally.events,
});

/**
 * The share of dismissed events per band of detection confidence, over the events created
 * in the period (DET-25, DET-56, CL-DET-24): the bands of `detection.confidenceBandWidth`
 * points, only those holding an event, from the lowest, then one user-origin row for the
 * events whose classification origin is `user` (CL-DET-07), whatever confidence they store.
 * An event of the model that has no confidence has no band and is left out. An event counts
 * as dismissed when it is dismissed at the time of the read, whatever the instant of its
 * dismissal. The confidence is the model's self-assessment, not a probability (DET-25).
 */
export async function dismissalRateByBand(
  db: Executor,
  period: DetectionPeriod,
): Promise<readonly BandDismissals[]> {
  const width = await getParam(db, 'detection.confidenceBandWidth');
  const [createdFrom, createdBefore] = [new Date(period.from), new Date(period.to)];
  const rows = await db
    .select({
      origin: events.classificationOrigin,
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
    .groupBy(events.classificationOrigin, events.detectionConfidence, events.detectedStatus);
  const bands = new Map<number, Tally>();
  let owner = NONE;
  for (const { origin, confidence, status, total } of rows) {
    const isDismissed = status === 'dismissed';
    if (origin === 'user') {
      owner = added(owner, total, isDismissed);
    } else if (confidence !== null) {
      const from = bandStart(confidence, width);
      bands.set(from, added(bands.get(from) ?? NONE, total, isDismissed));
    }
  }
  // The bands come in order by construction, from the lowest, then the owner's row.
  const starts = Array.from(
    { length: Math.ceil(MAX_CONFIDENCE / width) },
    (_, index) => index * width,
  );
  const banded = starts.flatMap((from) => {
    const tally = bands.get(from);
    return tally === undefined ? [] : [rowOf(bandFrom(from, width), tally)];
  });
  return owner.events === 0 ? banded : [...banded, rowOf(null, owner)];
}

import 'server-only';

import { getDb } from '@/lib/db';
import { dismissalRateByBand, qualityIndicators, runs } from '@/lib/detection';
import { getParam } from '@/lib/params';
import { periodInstants } from '@/lib/time';

import { readAddress } from './params';

import type { AddressParams, JournalAddress } from './params';
import type { Database } from '@/lib/db';
import type { BandDismissals, DetectionJournalEntry, ModelIndicators } from '@/lib/detection';
import type { InstantPeriod } from '@/lib/time';

/** The quality indicators of the period chosen: one row per model, and the dismissals by band. */
export type PeriodIndicators = Readonly<{
  models: readonly ModelIndicators[];
  bands: readonly BandDismissals[];
}>;

/** What the detection journal shows for an address. */
export type DetectionJournalScreen = Readonly<{
  /** The owner's zone, in which the instants are written and the period's days are read. */
  zone: string;
  address: JournalAddress;
  /** The entries of the page asked for, newest first. */
  entries: readonly DetectionJournalEntry[];
  hasNextPage: boolean;
  /** The indicators of the period, or null until both of its days are chosen (DET-56). */
  indicators: PeriodIndicators | null;
}>;

/** Whether an entry's run started in `period`, its start included and its end excluded, an open bound leaving its side open (CL-DET-24). */
function isStartedIn(entry: DetectionJournalEntry, period: InstantPeriod): boolean {
  return (
    (period.from === null || entry.startedAt >= period.from) &&
    (period.to === null || entry.startedAt < period.to)
  );
}

/** The indicators of `period` once both of its bounds are chosen, null otherwise (DET-25, DET-56). */
async function indicatorsOf(db: Database, period: InstantPeriod): Promise<PeriodIndicators | null> {
  const { from, to } = period;
  if (from === null || to === null) {
    return null;
  }
  const [models, bands] = await Promise.all([
    qualityIndicators(db, { from, to }),
    dismissalRateByBand(db, { from, to }),
  ]);
  return { models, bands };
}

/**
 * What /collection/detection-journal shows for the address `params` (DET-55, DET-56,
 * DET-25, CA-DET-33, IHM-18): the entries of the runs started in the owner's days of the
 * period, in `display.timeZone`, each bound open when left empty, newest first as `runs`
 * gives them, cut in pages of `display.listPageSize`; and, once both days are chosen, the
 * quality indicators and the dismissal rate by band of that period. A refused period
 * applies nothing: every entry, and no indicator.
 */
export async function readDetectionJournal(
  db: Database,
  params: AddressParams,
): Promise<DetectionJournalScreen> {
  const [zone, pageSize] = await Promise.all([
    getParam(db, 'display.timeZone'),
    getParam(db, 'display.listPageSize'),
  ]);
  const address = readAddress(params);
  const period = periodInstants(address.period, zone);
  const entries = await runs(db);
  const inPeriod = entries.filter((entry) => isStartedIn(entry, period));
  const start = (address.page - 1) * pageSize;
  return {
    zone,
    address,
    entries: inPeriod.slice(start, start + pageSize),
    hasNextPage: inPeriod.length > start + pageSize,
    indicators: await indicatorsOf(db, period),
  };
}

/**
 * The detection journal of an address, read from the application's database (DET-55, DET-56,
 * DET-25, CA-DET-33). A server without a database is a deployment fault, which the error
 * screen shows: it throws.
 */
export async function readDetectionJournalScreen(
  params: AddressParams,
): Promise<DetectionJournalScreen> {
  const database = await getDb();
  if (!database.ok) {
    throw new Error(`The server cannot read the detection journal: ${database.error.kind}.`);
  }
  return readDetectionJournal(database.db, params);
}

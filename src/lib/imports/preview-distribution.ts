// The seasons of the events to add and their distribution by type and season (IMP-22,
// BKT-28, CL-STA-28, CL-IMP-36): every season that the stored spans place in a type's
// retained period is listed, those without any event included, so that the owner sees the
// holes of the coverage; no season is guessed.
import 'server-only';

import { seasonOfDate } from '@/lib/stats-engine';
import { gameDay, toEpochMs, toIsoDate } from '@/lib/time';

import type { ExchangeDate } from '@/lib/ai-exchange';
import type { RetainedPeriod, SeasonSpan } from '@/lib/stats-engine';

/** The season of an event to add (CL-STA-28): known, or one of two while no stored span files it (CL-IMP-36). */
export type EventSeason =
  | Readonly<{ kind: 'season'; season: string }>
  | Readonly<{ kind: 'season_to_confirm'; candidates: readonly [string, string] }>;

/** An event to add, by the type it would be recorded under and its season. */
export type FiledEvent = Readonly<{ eventTypeId: string; season: EventSeason }>;

/**
 * The events to add of one type by season (IMP-22, BKT-28, CL-IMP-36): each season that the
 * stored spans place in the type's retained period, and each season that holds one of
 * them, with their counts, zero included, in their order; then one row per pair of
 * candidate seasons of the events whose season is to confirm, in the order first met.
 */
export type TypeDistribution = Readonly<{
  eventTypeId: string;
  seasons: readonly Readonly<{ season: string; count: number }>[];
  toConfirm: readonly Readonly<{ candidates: readonly [string, string]; count: number }>[];
}>;

// The digits of the year a season such as 2024-25 starts in.
const YEAR_DIGITS = 4;

/** The year that a season starts in. */
function startYearOf(season: string): number {
  return Number(season.slice(0, YEAR_DIGITS));
}

/** The day that files an event by season (CL-STA-28): its calendar date as written, or the US date of its instant. */
function seasonDayOf(date: ExchangeDate): string {
  return date.kind === 'instant' ? gameDay(toEpochMs(date.at)) : date.on;
}

/**
 * The season of an event dated `date` (CL-STA-28, CL-IMP-36): the one that the stored
 * `spans` file its day in, or the two it lies between while none does.
 */
export function seasonOf(date: ExchangeDate, spans: readonly SeasonSpan[]): EventSeason {
  const season = seasonOfDate(toIsoDate(seasonDayOf(date)), spans);
  return season.ok
    ? { kind: 'season', season: season.season }
    : { kind: 'season_to_confirm', candidates: season.error.candidates };
}

/**
 * Whether the stored season `span` lies in `period`, a span still in progress reaching
 * past its last game; without a retained period, whether it lies between the first and
 * the last season of `held`.
 */
function isListed(
  span: SeasonSpan,
  period: RetainedPeriod | undefined,
  held: readonly string[],
): boolean {
  return period === undefined
    ? held.some((first) => first <= span.season) && held.some((last) => last >= span.season)
    : span.firstGameOn <= period.endOn &&
        (span.lastGameOn === null || span.lastGameOn >= period.startOn);
}

/** The distribution of the events `seasons` of the type `eventTypeId`, retained over `period` if at all. */
function typeDistribution(
  eventTypeId: string,
  seasons: readonly EventSeason[],
  { period, spans }: Readonly<{ period: RetainedPeriod | undefined; spans: readonly SeasonSpan[] }>,
): TypeDistribution {
  const held = seasons.filter((season) => season.kind === 'season').map((season) => season.season);
  const listed = spans.filter((span) => isListed(span, period, held)).map(({ season }) => season);
  const toConfirm = new Map<string, TypeDistribution['toConfirm'][number]>();
  for (const season of seasons) {
    if (season.kind !== 'season_to_confirm') {
      continue;
    }
    const key = season.candidates.join(' ');
    const row = toConfirm.get(key);
    toConfirm.set(key, { candidates: season.candidates, count: (row?.count ?? 0) + 1 });
  }
  return {
    eventTypeId,
    seasons: [...new Set([...listed, ...held])]
      .toSorted((left, right) => startYearOf(left) - startYearOf(right))
      .map((season) => ({ season, count: held.filter((one) => one === season).length })),
    toConfirm: [...toConfirm.values()],
  };
}

/**
 * The distribution of the events to add by type and season (IMP-22, BKT-28, CL-STA-28,
 * CL-IMP-36): one row per type of the retained coverage, in its order, with or without an
 * event to add, then one per other type of the events to add, in the order of the result,
 * such as the surviving type of a merge that the request does not hold (CL-IMP-21). A
 * type of the coverage lists every season that the stored `spans` place in its retained
 * period; another type the stored seasons between the first and the last that hold one of
 * its events. A season that holds an event is always listed, and a season that no stored
 * span gives is never guessed.
 */
export function distributionOf(
  filed: readonly FiledEvent[],
  retainedPeriods: readonly RetainedPeriod[],
  spans: readonly SeasonSpan[],
): readonly TypeDistribution[] {
  const typeIds = new Set([
    ...retainedPeriods.map(({ eventTypeId }) => eventTypeId),
    ...filed.map(({ eventTypeId }) => eventTypeId),
  ]);
  return [...typeIds].map((typeId) =>
    typeDistribution(
      typeId,
      filed.filter(({ eventTypeId }) => eventTypeId === typeId).map(({ season }) => season),
      { period: retainedPeriods.find(({ eventTypeId }) => eventTypeId === typeId), spans },
    ),
  );
}

import { z } from 'zod';

import { parsePeriod } from '@/lib/time';
import { periodErrorSentence } from '@/lib/wording';

import type { VerdictLevel } from '@/lib/stats-engine';
import type { DatePeriod, PeriodError } from '@/lib/time';

/** The names of the screen's address parameters, one per field of its filter (IHM-33). */
export const PARAMS = {
  player: 'player',
  type: 'type',
  verdict: 'verdict',
  from: 'from',
  to: 'to',
  late: 'late',
} as const;

/** The verdict levels that the filter offers, in the order of their glossary table (SEN-23). */
export const VERDICT_LEVELS = [
  'inconclusive',
  'possible',
  'probable',
] as const satisfies readonly VerdictLevel[];

// The value of the late-sheets mark when it is ticked, as the filter form sends it.
const TICKED = 'on';
const OPEN_PERIOD: DatePeriod = { from: null, to: null };

/**
 * The filters of the history (IHM-33): a player, a type and a verdict level, each null for
 * none, the owner's days of a period, each bound open when null, and the late sheets only.
 */
export type AlertsQuery = Readonly<{
  playerId: string | null;
  eventTypeId: string | null;
  verdict: VerdictLevel | null;
  period: DatePeriod;
  lateOnly: boolean;
}>;

/**
 * What the address asks for: its filters without the values refused, the days of the period
 * as it wrote them, and why each of them was refused, under the name of its field.
 */
export type AlertsAddress = Readonly<{
  query: AlertsQuery;
  days: Readonly<{ from: string; to: string }>;
  errors: Readonly<Record<string, string>>;
}>;

/** The screen's address parameters, as Next.js gives them. */
export type AddressParams = Readonly<Record<string, string | string[] | undefined>>;

// One value written once in the address; an empty, repeated or missing one names nothing.
const named = z.string().min(1).optional().catch(undefined);
// A day as the address writes it, for its field to show; a repeated one shows nothing.
const written = z.string().catch('');

const ADDRESS = z.object({
  [PARAMS.player]: named,
  [PARAMS.type]: named,
  [PARAMS.verdict]: z.enum(VERDICT_LEVELS).optional().catch(undefined),
  [PARAMS.from]: written,
  [PARAMS.to]: written,
  [PARAMS.late]: z.literal(TICKED).optional().catch(undefined),
});

/** The sentence of each refused day of a period, under the name of its field (IHM-49). */
function periodErrors({ from, to }: PeriodError): Readonly<Record<string, string>> {
  return {
    ...(from !== undefined && { [PARAMS.from]: periodErrorSentence(from.kind) }),
    ...(to !== undefined && { [PARAMS.to]: periodErrorSentence(to.kind) }),
  };
}

/**
 * Reads the filters that the address asks for (IHM-33, IHM-49): the player and the type it
 * names, a verdict level of its table, the owner's days of the period, both included and
 * each open when left empty (TRV-72), and the late sheets when their mark is ticked. A
 * choice that is empty, repeated or outside its list applies no filter; a period with a day
 * that cannot be read, or that ends before it starts, is refused with its field's error.
 */
export function readAddress(params: AddressParams): AlertsAddress {
  const address = ADDRESS.parse(params);
  const period = parsePeriod({ from: params[PARAMS.from], to: params[PARAMS.to] });
  return {
    query: {
      playerId: address[PARAMS.player] ?? null,
      eventTypeId: address[PARAMS.type] ?? null,
      verdict: address[PARAMS.verdict] ?? null,
      period: period.ok ? period.period : OPEN_PERIOD,
      lateOnly: address[PARAMS.late] === TICKED,
    },
    days: { from: address[PARAMS.from], to: address[PARAMS.to] },
    errors: period.ok ? {} : periodErrors(period.error),
  };
}

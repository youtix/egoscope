// The warnings of a calendar-derived profile, and the first covered season that they
// name (CL-STA-22, CL-STA-24, CL-JOU-16, CL-JOU-18), which games gives with the
// coverage of each season (module map, section 1.2, rule 7).
import { coveredSeasons, firstCoveredSeason } from '@/lib/games';

import type { ProfileWarning } from './calculation-values';
import type { Database, Transaction } from '@/lib/db';
import type { EpochMs } from '@/lib/time';

type Reader = Database | Transaction;

/**
 * What the calendar-derived warnings of a profile read (CL-STA-24, CL-JOU-16, CL-JOU-18):
 * the type's calendar derivation, none for a type that is not calendar-derived; the
 * month of the player's birthday, null while it is not recorded; the season of his first
 * NBA game, null while it is unknown; and the first covered season, null only while the
 * statistics source is not configured, or when no season from the source's first one on
 * is covered.
 */
export type CalendarFacts = Readonly<{
  calendarDerivation: 'birthday' | 'former_team' | null;
  birthdayMonth: number | null;
  firstNbaSeason: string | null;
  firstCoveredSeason: string | null;
}>;

/**
 * The first covered season at `at` (CL-STA-22, CL-STA-12, CL-STA-24, CL-STA-30), or null
 * while the statistics source is not configured: the source's first season, known before
 * any read, unless games stores it as not covered; then the earliest stored season that
 * is covered, its games read or pending, or null when none is. Past seasons are stored
 * newest first down to the source's first one, so a stored first season always has its
 * later seasons stored; and every season before the source's first one is not covered.
 */
export async function coveredFromSeason(db: Reader, at: EpochMs): Promise<string | null> {
  const sheet = firstCoveredSeason();
  if (!sheet.ok) {
    return null;
  }
  const stored = await coveredSeasons(db, { at, firstCoveredSeason: sheet.value });
  const isSheetStored = stored.some(({ season }) => season === sheet.value);
  return isSheetStored
    ? (stored.find(({ coverage }) => coverage !== 'not_covered')?.season ?? null)
    : sheet.value;
}

/**
 * The warnings of a calendar-derived profile (CL-STA-24, CL-JOU-16, CL-JOU-18): on a
 * birthday profile, "birthday not recorded" while the day and month are missing, else the
 * season from which birthday games are counted when his career may start before it, his
 * first NBA game earlier or unknown; on a former-team profile, the season with which its
 * team history starts. None for another type, nor while the first covered season is
 * unknown.
 */
export function calendarWarnings(facts: CalendarFacts): ProfileWarning[] {
  const { calendarDerivation, firstCoveredSeason: season } = facts;
  if (calendarDerivation === 'birthday' && facts.birthdayMonth === null) {
    return [{ kind: 'birthday_not_recorded' }];
  }
  if (calendarDerivation === null || season === null) {
    return [];
  }
  if (calendarDerivation === 'former_team') {
    return [{ kind: 'team_history_from', season }];
  }
  const isEarlier = facts.firstNbaSeason === null || facts.firstNbaSeason < season;
  return isEarlier ? [{ kind: 'birthday_counted_from', season }] : [];
}

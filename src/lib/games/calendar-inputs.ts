// What the calendar derivation reads of one followed player (module map, section 1.2,
// rule 7): his membership, the derived value that games owns, computed once for both
// calendar-derived types, and the stored games of his teams, each with its day.
import 'server-only';

import { inArray, or } from 'drizzle-orm';

import { games } from '@/lib/db';

import { membershipOf, storedGame } from './stored-schedule';

import type { Reader, StoredGame } from './stored-schedule';
import type { PlayerId, PlayerLine, TeamStint } from '@/lib/stats-engine';

/**
 * What the calendar derivation reads of a followed player (CL-TAX-18, CL-STA-05): his
 * stints with teams and his box-score lines, from which his team games and his former
 * teams come, and every stored game of a team of his stints, of every season, phase and
 * status, each with its day (CL-TRV-03).
 */
export type CalendarInputs = Readonly<{
  stints: readonly TeamStint[];
  lines: readonly PlayerLine[];
  games: readonly StoredGame[];
}>;

/**
 * The inputs of the calendar derivation of `playerId` from stored data only (CL-TAX-18,
 * CL-TAX-19, CL-STA-05, STA-43): his stints, from his box-score lines and his team
 * history, his lines, and the stored games of every team he belonged to, in no particular
 * order. A player with no stint has no game.
 */
export async function calendarInputs(db: Reader, playerId: PlayerId): Promise<CalendarInputs> {
  const membership = await membershipOf(db, playerId);
  const teamIds = [...new Set(membership.stints.map(({ teamId }) => teamId))];
  const ofTeams = or(inArray(games.homeTeamId, teamIds), inArray(games.awayTeamId, teamIds));
  const rows = await db.select().from(games).where(ofTeams);
  return { ...membership, games: rows.map((row) => storedGame(row)) };
}

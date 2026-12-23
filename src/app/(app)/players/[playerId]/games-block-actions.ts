'use server';

import { refresh } from 'next/cache';
import { redirect } from 'next/navigation';
import { z } from 'zod';

import { requireSession } from '@/lib/auth';
import { getDb, isUuid } from '@/lib/db';
import { requestRefetch } from '@/lib/games';
import { paths } from '@/lib/navigation';
import { err, ok, toActionState } from '@/lib/result';
import { requestRun } from '@/lib/scheduler';
import { registry } from '@/lib/tasks';
import { now } from '@/lib/time';
import { sentence } from '@/lib/wording';

import { GAME_FIELD, SCOPE_FIELD, SCOPES, SEASON_FIELD } from './games-block-fields';
import { currentSeasonAt, playerSeason, refetchableGames } from './games-block-reads';

import type { Scope } from './games-block-fields';
import type { PlayerSeason } from './games-block-reads';
import type { Database } from '@/lib/db';
import type { FetchPriority, RefetchNeed, RefetchRefusal } from '@/lib/games';
import type { ActionMessages, ActionState, FailureMessage, Result } from '@/lib/result';
import type { EpochMs } from '@/lib/time';
import type { Route } from 'next';

/** What the refetch form shows after an attempt (STA-44). */
export type RefetchState = ActionState;

/** A refusal of the refetch: a choice that is not his, an answer of the games module, or a server that cannot answer. */
type Refusal =
  | RefetchRefusal
  | Readonly<{ kind: 'invalid_scope' | 'invalid_season' | 'invalid_game' }>
  | Readonly<{ kind: 'nothing_to_read' | 'unavailable' }>;

// The levels of STA-40 that the owner's refetch follows (STA-44): a game of the season that
// the block shows, or the current season, goes with the past day's results and the
// corrections, level 3; an earlier season or the whole history with the rest of the career,
// level 5.
const CURRENT_SEASON_LEVEL: FetchPriority = 3;
const CAREER_LEVEL: FetchPriority = 5;

// The scope that the form sent, and the season and game it chose, an absent one empty.
const SCOPE = z.enum(SCOPES);
const CHOICE = z.string().catch('');

const INVALID_SCOPE: Refusal = { kind: 'invalid_scope' };
const INVALID_SEASON: Refusal = { kind: 'invalid_season' };
const INVALID_GAME: Refusal = { kind: 'invalid_game' };
const NOTHING_TO_READ: Refusal = { kind: 'nothing_to_read' };
const UNAVAILABLE: Refusal = { kind: 'unavailable' };

/** The message of a refusal that one field explains. */
function fieldMessage(field: string, message: string): FailureMessage {
  return { message, fieldErrors: { [field]: [message] } };
}

/** The answer to a refusal: the field it concerns, or a message on the whole form. */
function refusalMessage(refusal: Refusal): FailureMessage {
  switch (refusal.kind) {
    case 'invalid_scope': {
      return fieldMessage(SCOPE_FIELD, sentence('statistics.refetchChooseScope'));
    }
    case 'invalid_season': {
      return fieldMessage(SEASON_FIELD, sentence('statistics.refetchChooseSeason'));
    }
    case 'invalid_game': {
      return fieldMessage(GAME_FIELD, sentence('statistics.refetchChooseGame'));
    }
    case 'game_not_found': {
      return { message: sentence('statistics.refetchGameGone') };
    }
    case 'not_configured': {
      return { message: sentence('statistics.refetchNotConfigured') };
    }
    case 'nothing_to_read': {
      return { message: sentence('statistics.refetchNothingToRead') };
    }
    case 'unavailable': {
      return { message: sentence('statistics.refetchUnavailable') };
    }
  }
}

const MESSAGES: ActionMessages<Refusal> = {
  succeeded: sentence('statistics.refetchRequested'),
  changedElsewhere: sentence('interface.changedElsewhereMessage'),
  failed: refusalMessage,
};

/**
 * The level of a refetch of `season`, one of the player's `seasons` (STA-40, STA-44): that
 * of the career for a season earlier than the current one. Seasons, named by their years,
 * sort as they were played.
 */
async function seasonLevel(
  db: Database,
  season: string,
  { at, seasons }: Readonly<{ at: EpochMs; seasons: readonly string[] }>,
): Promise<FetchPriority> {
  const current = await currentSeasonAt(db, at, seasons);
  return current !== undefined && season >= current ? CURRENT_SEASON_LEVEL : CAREER_LEVEL;
}

/**
 * The need of the refetch that the form chose, at the level of STA-40 (STA-44, CL-STA-33):
 * his whole history; one of his seasons; or one of the final games of the season that his
 * indicators name, a game of an earlier season being refetched with its season.
 */
async function needOf(
  db: Database,
  { scope, formData }: Readonly<{ scope: Scope; formData: FormData }>,
  { playerId, season, at }: Readonly<{ playerId: string; season: PlayerSeason; at: EpochMs }>,
): Promise<Result<RefetchNeed, Refusal>> {
  switch (scope) {
    case 'history': {
      return ok({ kind: 'history', playerId, priority: CAREER_LEVEL });
    }
    case 'season': {
      const chosen = CHOICE.parse(formData.get(SEASON_FIELD));
      if (!season.seasons.includes(chosen)) {
        return err(INVALID_SEASON);
      }
      const priority = await seasonLevel(db, chosen, { at, seasons: season.seasons });
      return ok({ kind: 'season', season: chosen, priority });
    }
    case 'game': {
      const chosen = CHOICE.parse(formData.get(GAME_FIELD));
      const game = refetchableGames(season.seasonGames).find(
        (teamGame) => String(teamGame.game.id) === chosen,
      );
      return game === undefined
        ? err(INVALID_GAME)
        : ok({ kind: 'game', gameId: game.game.id, priority: CURRENT_SEASON_LEVEL });
    }
  }
}

/** The need that the form chose, once his season is read: a choice that is not his is refused (STA-44, CL-STA-33). */
async function chosenNeed(
  db: Database,
  playerId: string,
  formData: FormData,
): Promise<Result<RefetchNeed, Refusal>> {
  const scope = SCOPE.safeParse(formData.get(SCOPE_FIELD));
  if (!scope.success) {
    return err(INVALID_SCOPE);
  }
  const at = now();
  const season = await playerSeason(db, playerId, at);
  return needOf(db, { scope: scope.data, formData }, { playerId, season, at });
}

/**
 * Queues the refetch that the form chose for the player, then requests a run of the
 * `statistics-fetch` task (STA-44, TRV-33), or gives why nothing was queued.
 */
async function refetched(playerId: string, formData: FormData): Promise<Result<EpochMs, Refusal>> {
  if (!isUuid(playerId)) {
    // A malformed identifier names no player, so nothing of his is there to refetch.
    return err(NOTHING_TO_READ);
  }
  const database = await getDb();
  if (!database.ok) {
    return err(UNAVAILABLE);
  }
  const need = await chosenNeed(database.db, playerId, formData);
  if (!need.ok) {
    return need;
  }
  const queued = await requestRefetch(database.db, need.value);
  if (!queued.ok) {
    return queued;
  }
  if (queued.value === null) {
    return err(NOTHING_TO_READ);
  }
  // Requested once the need is queued: deferred or refused, the need waits in the queue.
  await requestRun(database.db, registry(), 'statistics-fetch');
  return ok(queued.value);
}

/**
 * Forces the refetch of one game, one season or the whole history of a player, from the
 * games block of his page (STA-44, STA-40, CL-STA-33, IHM-22): for an open session only
 * (TRV-58), and only for a season or a game that is his. The need is queued through
 * `games.requestRefetch` at the level of STA-40; once it is queued, a run of the
 * `statistics-fetch` task is requested (TRV-33), whose answer, deferred or the task not yet
 * active, leaves the need queued and the message unchanged. A refusal keeps the form and
 * its input, with what to put right.
 */
export async function refetchStatistics(
  playerId: string,
  _previous: RefetchState,
  formData: FormData,
): Promise<RefetchState> {
  const session = await requireSession(paths.player(playerId));
  if (!session.ok) {
    return 'redirect' in session.error
      ? // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- auth writes the target, a login or choose-password address, as a string, as screen-guard.ts reads it, so typed routes cannot check it
        redirect(session.error.redirect as Route)
      : toActionState(err(UNAVAILABLE), MESSAGES);
  }
  const requested = await refetched(playerId, formData);
  if (requested.ok) {
    refresh();
  }
  return toActionState(requested, MESSAGES);
}

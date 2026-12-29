'use server';

import { refresh } from 'next/cache';
import { redirect } from 'next/navigation';

import { requireSession } from '@/lib/auth';
import { getDb } from '@/lib/db';
import { refetchChoices, requestRefetch } from '@/lib/games';
import { paths } from '@/lib/navigation';
import { getParam } from '@/lib/params';
import { err, ok } from '@/lib/result';
import { requestRun } from '@/lib/scheduler';
import { registry } from '@/lib/tasks';
import { formatInstant, now, toEpochMs } from '@/lib/time';
import { sentence } from '@/lib/wording';

import { GAME_FIELD, PLAYER_FIELD, SCOPE_FIELD, SCOPES, SEASON_FIELD } from './refetch-fields';

import type { Scope } from './refetch-fields';
import type { Database } from '@/lib/db';
import type { RefetchChoices, RefetchNeed, RefetchRefusal } from '@/lib/games';
import type { ActionState, FailureMessage, Result } from '@/lib/result';
import type { Route } from 'next';

/** The message of a refusal that one field explains. */
function fieldMessage(field: string, message: string): FailureMessage {
  return { message, fieldErrors: { [field]: [message] } };
}

/** The answer of a refused refetch: a fixed sentence, which holds no word of an error (TRV-64). */
function refused({ message, fieldErrors = {} }: FailureMessage): ActionState {
  return { status: 'failed', message, fieldErrors };
}

/** The message while the app cannot request a refetch: no database, or a session that cannot be checked. */
function unavailable(): FailureMessage {
  return { message: sentence('statistics.refetchUnavailable') };
}

/** The message of a refusal of the games module. */
function refusalMessage(refusal: RefetchRefusal): FailureMessage {
  return {
    message: sentence(
      refusal.kind === 'game_not_found'
        ? 'statistics.refetchGameGone'
        : 'statistics.refetchNotConfigured',
    ),
  };
}

/**
 * The need that the form chose for `scope`, at the level of its choice (CL-STA-36): the
 * game, the season or the player sent is looked up among `choices`, never trusted, and one
 * that is not offered is refused beside its field.
 */
function chosenNeed(
  scope: Scope,
  formData: FormData,
  choices: RefetchChoices,
): Result<RefetchNeed, FailureMessage> {
  switch (scope) {
    case 'game': {
      const sent = formData.get(GAME_FIELD);
      const game = choices.games.find(({ id }) => String(id) === sent);
      return game === undefined
        ? err(fieldMessage(GAME_FIELD, sentence('crossCutting.statusRefetchChooseGame')))
        : ok({ kind: 'game', gameId: game.id, priority: game.priority });
    }
    case 'season': {
      const sent = formData.get(SEASON_FIELD);
      const season = choices.seasons.find((offered) => offered.season === sent);
      return season === undefined
        ? err(fieldMessage(SEASON_FIELD, sentence('crossCutting.statusRefetchChooseSeason')))
        : ok({ kind: 'season', season: season.season, priority: season.priority });
    }
    case 'history': {
      const sent = formData.get(PLAYER_FIELD);
      const player = choices.players.find(({ id }) => id === sent);
      return player === undefined
        ? err(fieldMessage(PLAYER_FIELD, sentence('crossCutting.statusRefetchChoosePlayer')))
        : ok({ kind: 'history', playerId: player.id, priority: player.priority });
    }
  }
}

/**
 * Queues `need`, then asks for a run of the `statistics-fetch` task once the need is
 * committed, whose answer is ignored: deferred or refused, the need waits in the queue
 * (CL-TRV-35). Gives the message of the request, with the instant of its next read in the
 * owner's zone, or why nothing was queued. A unit that was pending already keeps its next
 * attempt, which has passed when it was due and not read yet: it is read from now on.
 */
async function requested(db: Database, need: RefetchNeed): Promise<Result<string, FailureMessage>> {
  const queued = await requestRefetch(db, need);
  if (!queued.ok) {
    return err(refusalMessage(queued.error));
  }
  if (queued.value === null) {
    return err({ message: sentence('crossCutting.statusRefetchNothingToRead') });
  }
  await requestRun(db, registry(), 'statistics-fetch');
  const zone = await getParam(db, 'display.timeZone');
  const nextRead = toEpochMs(Math.max(queued.value, now()));
  const date = formatInstant(nextRead, zone, 'short');
  return ok(sentence('crossCutting.statusRefetchRequested', { date }));
}

/** Requests the refetch that the form chose among what the screen offers now (STA-44). */
async function refetched(formData: FormData): Promise<Result<string, FailureMessage>> {
  const scope = SCOPES.find((value) => value === formData.get(SCOPE_FIELD));
  if (scope === undefined) {
    return err(fieldMessage(SCOPE_FIELD, sentence('crossCutting.statusRefetchChooseScope')));
  }
  const database = await getDb();
  if (!database.ok) {
    return err(unavailable());
  }
  const { db } = database;
  const need = chosenNeed(scope, formData, await refetchChoices(db, now()));
  return need.ok ? requested(db, need.value) : need;
}

/**
 * Forces the refetch of one game, one season or a player's whole history from the status
 * screen (STA-44, IHM-70): for an open session only, which it checks first (TRV-58), and
 * only for what `games.refetchChoices` offers. The operation queues the need at its level
 * and writes the journal entry (STA-40, TRV-41); a run of the `statistics-fetch` task is
 * then requested (TRV-33). A refusal queues nothing and says what to put right.
 */
export async function refetchFromStatus(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const session = await requireSession(paths.status());
  if (!session.ok) {
    return 'redirect' in session.error
      ? // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- auth writes the target, a login or choose-password address, as a string, as screen-guard.ts reads it, so typed routes cannot check it
        redirect(session.error.redirect as Route)
      : refused(unavailable());
  }
  const answer = await refetched(formData);
  if (!answer.ok) {
    return refused(answer.error);
  }
  refresh();
  return { status: 'succeeded', message: answer.value };
}

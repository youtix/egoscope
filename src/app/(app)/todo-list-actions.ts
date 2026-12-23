'use server';

import { refresh } from 'next/cache';
import { redirect } from 'next/navigation';
import { z } from 'zod';

import { requireSession } from '@/lib/auth';
import { getDb } from '@/lib/db';
import { hide } from '@/lib/incidents';
import { paths } from '@/lib/navigation';
import { declinePauseSuggestion } from '@/lib/players';
import { todoList } from '@/lib/todo';
import { label, sentence } from '@/lib/wording';

import type { Database } from '@/lib/db';
import type { PlayerDetail, StatusRefusal } from '@/lib/players';
import type { ActionState } from '@/lib/result';
import type { Route } from 'next';

/**
 * The player as he now stands, which the "changed elsewhere" notice shows in plain words:
 * his status, and whether the pause is still suggested to him, which only then offers a
 * second "Not now", with his version (CL-IHM-18, JOU-22).
 */
type CurrentPlayer = Readonly<{
  version: number;
  suggestion: string;
  status: string;
  isSuggested: boolean;
}>;

/** What the "Hide" button of an incident shows after a press: nothing once it is done. */
export type HideState = ActionState;

/** What the "Not now" button of a pause suggestion shows after a press. */
export type DeclineState = ActionState<CurrentPlayer>;

// What a form shows before a press, and after one that the refreshed list answers.
const IDLE = { status: 'idle' } as const;
// The largest identifier that the integer column of an incident holds.
const MAX_INCIDENT_ID = 2_147_483_647;
const INCIDENT_ID = z.int().min(1).max(MAX_INCIDENT_ID);
// The player's identifier needs no form of its own: `declinePauseSuggestion` answers one
// that no player has as gone.
const DECLINE = z.strictObject({ playerId: z.string(), expectedVersion: z.int().nonnegative() });

/** A refusal with its message and no field to fix. */
function failed(message: string): ActionState {
  return { status: 'failed', message, fieldErrors: {} };
}

/**
 * The database for an action of the to-do list, for an open session only (TRV-58): a
 * device without one goes to the login page, which comes back to Home; null when the
 * session or the database cannot be reached.
 */
async function databaseForHome(): Promise<Database | null> {
  const session = await requireSession(paths.home());
  if (!session.ok) {
    if ('redirect' in session.error) {
      // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- auth writes the target, a login or choose-password address, as a string, which typed routes cannot check, as the screen guard does
      redirect(session.error.redirect as Route);
    }
    return null;
  }
  const database = await getDb();
  return database.ok ? database.db : null;
}

/**
 * Hides the open incident `incidentId` from the to-do list, at the owner's request (IHM-20,
 * CL-IHM-20, CL-TRV-11): it stays open while its cause lasts, in the journal and on the
 * status screen, and counts among the hidden incidents. An incident that closed meanwhile
 * has left the list already, which is what the owner wanted: the list is refreshed and no
 * error is shown. Records nothing else, no recalculation and no notification (C-38).
 */
export async function hideIncident(incidentId: number): Promise<HideState> {
  const db = await databaseForHome();
  if (db === null) {
    return failed(sentence('interface.incidentNotHidden'));
  }
  const parsed = INCIDENT_ID.safeParse(incidentId);
  if (parsed.success) {
    await db.transaction(async (tx) => hide(tx, parsed.data));
  }
  refresh();
  return IDLE;
}

/**
 * Whether the to-do list still suggests pausing `playerId`, by the rule that Home itself
 * reads (JOU-22): a decline made elsewhere, or a game he played since, ends it.
 */
async function isPauseSuggested(db: Database, playerId: string): Promise<boolean> {
  const list = await todoList(db);
  return list.sections.some((section) =>
    section.items.some((item) => 'rowVersion' in item && item.ref.id === playerId),
  );
}

/**
 * The player as the notice shows him (CL-IHM-18): his status, and the suggestion under his
 * current name while it stands, or that it no longer does.
 */
function currentOf(player: PlayerDetail, isSuggested: boolean): CurrentPlayer {
  const name = { player: player.displayName };
  return {
    version: player.rowVersion,
    suggestion: isSuggested
      ? label('PauseSuggestionStatus', 'suggested', name)
      : sentence('interface.pauseNoLongerSuggested', name),
    status: label('PlayerStatus', player.status),
    isSuggested,
  };
}

/** The answer to a refused "Not now": the player as he now stands, or why nothing changed. */
async function refused(db: Database, refusal: StatusRefusal): Promise<DeclineState> {
  switch (refusal.kind) {
    case 'changed_elsewhere': {
      const isSuggested = await isPauseSuggested(db, refusal.current.id);
      return {
        status: 'changed_elsewhere',
        message: sentence('interface.changedElsewhereMessage'),
        current: currentOf(refusal.current, isSuggested),
      };
    }
    case 'transition_not_allowed': {
      return failed(sentence('interface.suggestionNoLongerApplies'));
    }
    case 'no_longer_exists': {
      return failed(sentence('interface.suggestionPlayerGone'));
    }
  }
}

/**
 * Declines the suggestion to pause `playerId` from the to-do list, if he is still at the
 * version `expectedVersion` that Home showed (JOU-22, IHM-20, CL-IHM-18): the item leaves
 * the list until a new game played and a new prolonged absence. Refused, in the order of
 * `declinePauseSuggestion`, for a player gone, a status without a suggestion and a stale
 * version, which shows the player as he now stands: when the pause is no longer suggested
 * to him, as after the same answer given on another device, the notice says so and offers
 * no second "Not now". Records nothing else (C-38).
 */
export async function declinePause(
  playerId: string,
  expectedVersion: number,
): Promise<DeclineState> {
  const db = await databaseForHome();
  if (db === null) {
    return failed(sentence('interface.suggestionNotDeclined'));
  }
  const parsed = DECLINE.safeParse({ playerId, expectedVersion });
  if (!parsed.success) {
    return failed(sentence('interface.suggestionPlayerGone'));
  }
  const result = await db.transaction(async (tx) =>
    declinePauseSuggestion(tx, parsed.data.playerId, parsed.data.expectedVersion),
  );
  if (!result.ok) {
    return refused(db, result.error);
  }
  refresh();
  return IDLE;
}

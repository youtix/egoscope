'use server';

import { redirect } from 'next/navigation';
import { z } from 'zod';

import { requireSession } from '@/lib/auth';
import { acceptSupplement, createRequest, get, update } from '@/lib/backtests';
import { getDb, isUuid } from '@/lib/db';
import { paths } from '@/lib/navigation';
import { now } from '@/lib/time';
import { label, sentence } from '@/lib/wording';

import { FILL_GAPS, KIND_FIELD, REDO } from './backtest-block-fields';

import type {
  CreateRequestRefusal,
  EditRefusal,
  RequestDetail,
  SupplementRefusal,
} from '@/lib/backtests';
import type { Database } from '@/lib/db';
import type { Route } from 'next';

/**
 * The request as it now stands, which the "changed elsewhere" notice shows in plain values,
 * and its version, which the next attempt sends (CL-IHM-18).
 */
type CurrentRequest = Readonly<{
  version: number;
  facts: readonly (readonly [term: string, details: string])[];
}>;

/**
 * What a form of the backtest block shows after an attempt: nothing yet, why the action did
 * nothing, or the request changed meanwhile, as it now stands (CL-IHM-18). An action that
 * succeeds leaves the page for the request.
 */
export type BlockActionState =
  | Readonly<{ status: 'idle' }>
  | Readonly<{ status: 'refused'; message: string }>
  | Readonly<{ status: 'changed_elsewhere'; message: string; current: CurrentRequest }>;

/** A supplement that the block proposes for its player: one type's, or the one after an incomplete import. */
export type ProposalAcceptance =
  | Readonly<{ proposal: 'type'; eventTypeId: string; playerId: string }>
  | Readonly<{ proposal: 'incomplete_import'; playerId: string }>;

/** The request to do that the block offers to update, and the version of it that the page showed. */
export type RequestUpdate = Readonly<{
  playerId: string;
  requestId: number;
  expectedVersion: number;
}>;

/** Why an action of the block did nothing, as its operation says, or a server that cannot answer. */
type Refusal =
  | CreateRequestRefusal
  | SupplementRefusal
  | Exclude<EditRefusal, 'season_not_offered'>
  | 'unavailable';

// The choice of the request form; anything else, as no choice for a player without a
// backtest, reads as "Fill gaps", which an initial request ignores (BKT-01).
const KIND = z.enum([FILL_GAPS, REDO]).catch(FILL_GAPS);
const PLAYER_ID = z.string().refine((id) => isUuid(id));
const ACCEPTANCE = z.discriminatedUnion('proposal', [
  z.strictObject({ proposal: z.literal('type'), eventTypeId: z.string(), playerId: PLAYER_ID }),
  z.strictObject({ proposal: z.literal('incomplete_import'), playerId: PLAYER_ID }),
]);
const UPDATE = z.strictObject({
  playerId: PLAYER_ID,
  requestId: z.int32().positive(),
  expectedVersion: z.int32().nonnegative(),
});

// The refusals of an update, and of an action that could not run.
const LATER_REFUSALS = [
  'request_not_found',
  'request_not_to_do',
  'no_type_left',
  'unavailable',
] as const;
type LaterRefusal = (typeof LATER_REFUSALS)[number];

const isLaterRefusal = (refusal: Refusal): refusal is LaterRefusal =>
  LATER_REFUSALS.some((later) => later === refusal);

/** What a refusal of an update, or an action that could not run, says (BKT-15, CL-IHM-19). */
function editRefusalSentence(
  refusal: Exclude<EditRefusal, 'season_not_offered'> | 'unavailable',
): string {
  switch (refusal) {
    case 'request_not_found': {
      return sentence('interface.itemNoLongerExists');
    }
    case 'request_not_to_do': {
      return sentence('backtests.requestNotToDo');
    }
    case 'no_type_left': {
      return sentence('backtests.updateLeavesNoType');
    }
    case 'unavailable': {
      return sentence('backtests.actionUnavailable');
    }
  }
}

/** What a refusal of a request or of a supplement says (BKT-01, BKT-02, BKT-05, BKT-07). */
function requestRefusalSentence(refusal: Exclude<Refusal, LaterRefusal>): string {
  switch (refusal) {
    case 'player_not_found': {
      return sentence('backtests.playerNotFound');
    }
    case 'player_withdrawn': {
      return sentence('backtests.playerWithdrawn');
    }
    case 'no_research_type': {
      return sentence('backtests.noRequestPossible');
    }
    case 'coverage_complete': {
      return sentence('backtests.coverageComplete');
    }
    case 'career_not_started': {
      return sentence('backtests.careerNotStarted');
    }
    case 'not_proposed': {
      return sentence('backtests.supplementNotProposed');
    }
  }
}

/** What a refusal says: what is wrong and how to put it right (BKT-01, BKT-02, BKT-07, BKT-15). */
function refusalSentence(refusal: Refusal): string {
  return isLaterRefusal(refusal) ? editRefusalSentence(refusal) : requestRefusalSentence(refusal);
}

const refused = (refusal: Refusal): BlockActionState => ({
  status: 'refused',
  message: refusalSentence(refusal),
});

/** The plain values of the request as it now stands, for the notice (CL-IHM-18). */
function changedElsewhereState(request: RequestDetail): BlockActionState {
  const requested = request.types.filter((type) => type.isRequested).map((type) => type.name);
  return {
    status: 'changed_elsewhere',
    message: sentence('interface.changedElsewhereMessage'),
    current: {
      version: request.rowVersion,
      facts: [
        [sentence('backtests.requestReference'), request.reference],
        [sentence('backtests.requestStatus'), label('BacktestRequestStatus', request.status)],
        [sentence('backtests.requestedTypes'), requested.join(', ')],
      ],
    },
  };
}

/**
 * The database of an action, for an open session only (TRV-58): a device without one goes
 * to the login page, which brings it back to the player's page; null when the server cannot
 * answer.
 */
async function sessionDatabase(playerId: string): Promise<Database | null> {
  const session = await requireSession(paths.player(playerId));
  if (!session.ok) {
    if ('redirect' in session.error) {
      // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- auth writes the login or choose-password address as a string, which typed routes cannot check, as the screen guard says
      redirect(session.error.redirect as Route);
    }
    return null;
  }
  const database = await getDb();
  return database.ok ? database.db : null;
}

/**
 * "Request a backtest" on the player's page (BKT-01, BKT-02, BKT-07, CA-BKT-02, CA-BKT-03):
 * an initial request for a player without a backtest, otherwise "Fill gaps" or "Redo" as
 * the form chose, in one transaction; then the owner goes to the request, the one created or
 * the request to do that the player already had, which nothing changes. A refusal keeps the
 * form and its choice, with what to put right.
 */
export async function requestBacktest(
  playerId: string,
  _previous: BlockActionState,
  formData: FormData,
): Promise<BlockActionState> {
  if (!isUuid(playerId)) {
    return refused('player_not_found');
  }
  const db = await sessionDatabase(playerId);
  if (db === null) {
    return refused('unavailable');
  }
  const kind = KIND.parse(formData.get(KIND_FIELD));
  const created = await db.transaction(async (tx) => createRequest(tx, playerId, kind));
  if (created.ok) {
    redirect(paths.request(created.value.id));
  }
  return refused(created.error);
}

/**
 * Accepts a supplement that the block proposes (BKT-05, BKT-06, CL-BKT-25, CL-BKT-26): the
 * supplement is created on the owner's day of the acceptance, in one transaction; then the
 * owner goes to its request, or to the request to do that the player already had, which
 * nothing changes. A proposal that is no longer derived is refused.
 */
export async function acceptProposal(acceptance: ProposalAcceptance): Promise<BlockActionState> {
  const parsed = ACCEPTANCE.safeParse(acceptance);
  if (!parsed.success) {
    return refused('not_proposed');
  }
  const db = await sessionDatabase(parsed.data.playerId);
  if (db === null) {
    return refused('unavailable');
  }
  const accepted = await db.transaction(async (tx) => acceptSupplement(tx, parsed.data));
  if (!accepted.ok) {
    return refused(accepted.error);
  }
  const [first] = accepted.value;
  return first === undefined ? refused('not_proposed') : redirect(paths.request(first.request.id));
}

/**
 * Updates the player's request to do so that it takes the proposed type (BKT-05, BKT-15,
 * CL-BKT-08, CL-BKT-26), if it is still at the version that the page showed: the update
 * regenerates the prompt under the same reference; then the owner goes to the request. A
 * request changed meanwhile shows as it now stands, and the next attempt updates that
 * version (CL-IHM-18); one imported or canceled meanwhile, or gone, is refused.
 */
export async function updateRequest(target: RequestUpdate): Promise<BlockActionState> {
  const parsed = UPDATE.safeParse(target);
  if (!parsed.success) {
    return refused('request_not_found');
  }
  const { playerId, requestId, expectedVersion } = parsed.data;
  const db = await sessionDatabase(playerId);
  if (db === null) {
    return refused('unavailable');
  }
  const updated = await db.transaction(async (tx) => update(tx, { requestId, expectedVersion }));
  if (updated.ok) {
    redirect(paths.request(requestId));
  }
  const { error } = updated;
  if (typeof error === 'string') {
    return refused(error);
  }
  const current = await get(db, requestId, now());
  return current === null ? refused('request_not_found') : changedElsewhereState(current);
}

// The tie of a research result to its request and its player (IMP-07, CL-IMP-32), with the
// notices of the request's state (IMP-08, CL-BKT-20): the reference first, then the
// player by his identifier, then by his name and its spelling variants, every name
// compared as the exchanges compare a value, without case or diacritics.
import 'server-only';

import { eq } from 'drizzle-orm';

import { canonicalValue, checkPastedTextSize, readResult } from '@/lib/ai-exchange';
import { requestsOfPlayer } from '@/lib/backtests';
import { backtestRequests, followedPlayers, playerNameVariants } from '@/lib/db';
import { isDeletedPlayer } from '@/lib/events';
import { err, ok } from '@/lib/result';

import type {
  BlockingError,
  ResearchResult,
  ResultWarning,
  TruncationRecovery,
} from '@/lib/ai-exchange';
import type { PlayerRequest, RequestDetail } from '@/lib/backtests';
import type { Database } from '@/lib/db';
import type { Result } from '@/lib/result';

/**
 * What the owner may open when a result is for another request (IMP-07, CL-IMP-32): the
 * request that its reference designates, or the requests of the other player it is about.
 */
export type TieOffer =
  | Readonly<{ kind: 'open_request'; requestId: number; reference: string }>
  | Readonly<{
      kind: 'open_player_requests';
      playerId: string;
      requests: readonly PlayerRequest[];
    }>;

/**
 * The offer to attach a result whose reference does not designate the request to it, its
 * player being the request's (CL-IMP-32): the player's other requests, newest first, with
 * their state and creation date, and whether the result carries the identifier of a
 * player whose data were deleted, which never attaches it by itself (CA-JOU-17).
 */
export type AttachmentOffer = Readonly<{
  otherRequests: readonly PlayerRequest[];
  isFormerIdentifier: boolean;
}>;

/**
 * The tie of a result (IMP-07, CL-IMP-32): to the request, with its whole-result warnings
 * and, when the reference did not designate the request, the offer to attach it; or
 * refused, with the blocking error and what the owner may open instead.
 */
export type Tie =
  | Readonly<{ ok: true; warnings: readonly ResultWarning[]; attachment: AttachmentOffer | null }>
  | Readonly<{ ok: false; error: BlockingError; offer: TieOffer | null }>;

/** A stored player with the names a result may give him: his display name, then his spelling variants. */
type NamedPlayer = Readonly<{ id: string; displayName: string; names: readonly string[] }>;

/**
 * The player a search finds (CL-IMP-32), and whether by his identifier: one, or none, a
 * name of several players finding none.
 */
type Found = Readonly<{ player: NamedPlayer; isById: boolean }> | undefined;

/** A request that a result's reference designates, with its player. */
type DesignatedRequest = Readonly<{
  id: number;
  reference: string;
  playerId: string;
  playerName: string;
}>;

/**
 * The request that a reference designates, compared as CL-IMP-22 says, with its player's
 * name (IMP-07); undefined for a missing reference or one of no request.
 */
async function requestByReference(
  db: Database,
  reference: string | undefined,
): Promise<DesignatedRequest | undefined> {
  if (reference === undefined) {
    return undefined;
  }
  const requests = await db
    .select({
      id: backtestRequests.id,
      reference: backtestRequests.reference,
      playerId: backtestRequests.playerId,
      playerName: followedPlayers.displayName,
    })
    .from(backtestRequests)
    .innerJoin(followedPlayers, eq(followedPlayers.id, backtestRequests.playerId));
  const designated = canonicalValue(
    reference,
    requests.map((request) => request.reference),
  );
  return requests.find((request) => request.reference === designated);
}

/**
 * Every stored player, whatever his status, with his name and its spelling variants, his
 * nicknames left out (JOU-08, CL-IMP-32). Two statements.
 */
async function namedPlayers(db: Database): Promise<readonly NamedPlayer[]> {
  const players = await db
    .select({ id: followedPlayers.id, displayName: followedPlayers.displayName })
    .from(followedPlayers);
  const variants = Map.groupBy(
    await db
      .select({ playerId: playerNameVariants.playerId, text: playerNameVariants.text })
      .from(playerNameVariants)
      .where(eq(playerNameVariants.kind, 'spelling')),
    ({ playerId }) => playerId,
  );
  return players.map((player) => ({
    ...player,
    names: [player.displayName, ...(variants.get(player.id) ?? []).map(({ text }) => text)],
  }));
}

/** Whether `name` is one of the names of `player`, without case or diacritics (CL-IMP-32). */
function isNameOf(name: string | undefined, player: NamedPlayer): boolean {
  return player.names.some((candidate) => canonicalValue(name, [candidate]) !== undefined);
}

/**
 * The player of a result (IMP-07, CL-IMP-32): by his identifier among the stored players,
 * else by his name among their names and variants, when exactly one player bears it.
 */
function findPlayer(players: readonly NamedPlayer[], player: ResearchResult['player']): Found {
  const id = canonicalValue(
    player.id,
    players.map((candidate) => candidate.id),
  );
  const byId = players.find((candidate) => candidate.id === id);
  if (byId !== undefined) {
    return { player: byId, isById: true };
  }
  const [bearer, ...others] = players.filter((candidate) => isNameOf(player.name, candidate));
  return bearer !== undefined && others.length === 0
    ? { player: bearer, isById: false }
    : undefined;
}

/**
 * The whole-result warnings of a result tied to its request (IMP-07, CL-BKT-20): a name
 * that is none of the request player's, then each other request of his still to do,
 * which the import leaves open.
 */
function warningsOf(
  player: NamedPlayer,
  name: string | undefined,
  otherRequests: readonly PlayerRequest[],
): readonly ResultWarning[] {
  const isNameDifferent = name !== undefined && !isNameOf(name, player);
  return [
    ...(isNameDifferent ? [{ kind: 'player_name_differs' } satisfies ResultWarning] : []),
    ...otherRequests
      .filter((other) => other.status === 'to_do')
      .map(({ reference }): ResultWarning => ({ kind: 'other_request_to_do', reference })),
  ];
}

/**
 * The refusal of a result whose reference designates `designated`, another request than
 * `request` (IMP-07, CA-IMP-03): named by its players when they differ and by its
 * reference otherwise, with that request to open.
 */
function otherRequestOf(request: RequestDetail, designated: DesignatedRequest): Tie {
  const error: BlockingError =
    designated.playerId === request.player.id
      ? { kind: 'other_request', reference: designated.reference }
      : {
          kind: 'other_request',
          resultPlayer: designated.playerName,
          requestPlayer: request.player.displayName,
        };
  const offer: TieOffer = {
    kind: 'open_request',
    requestId: designated.id,
    reference: designated.reference,
  };
  return { ok: false, error, offer };
}

/** The refusal of a result whose player `player` is not the request's, with his requests to open (CL-IMP-32). */
function otherPlayerOf(
  request: RequestDetail,
  player: NamedPlayer,
  requests: readonly PlayerRequest[],
): Tie {
  return {
    ok: false,
    error: {
      kind: 'other_request',
      resultPlayer: player.displayName,
      requestPlayer: request.player.displayName,
    },
    offer: { kind: 'open_player_requests', playerId: player.id, requests },
  };
}

/** The offer to attach a result of `player` here or to another of his requests `otherRequests` (CL-IMP-32, CA-JOU-17). */
async function attachmentOf(
  db: Database,
  player: ResearchResult['player'],
  otherRequests: readonly PlayerRequest[],
): Promise<AttachmentOffer> {
  const isFormerIdentifier = player.id !== undefined && (await isDeletedPlayer(db, player.id));
  return { otherRequests, isFormerIdentifier };
}

/**
 * Ties a research result to the request `request` it is pasted from (IMP-07, IMP-08,
 * CL-IMP-22, CL-IMP-32, CL-BKT-20, CA-IMP-03, CA-JOU-17). A reference that designates
 * another request refuses the result, `other_request`, with that request to open, named
 * by its players when they differ and by its reference otherwise. The player is sought by
 * his identifier among every stored player, whatever his status, then by his name and its
 * spelling variants: the request's player ties the result, with the offer to attach it
 * here or to another of his requests when the reference is missing or of no request, or
 * when the result gives an identifier that is not his; another player refuses it,
 * `other_request`, with his requests to open; no player, or a name that several players
 * bear, refuses it, `player_not_found`. The identifier of a player whose data were
 * deleted matches nobody, his name alone offering the attachment. A tied result warns of a
 * name that is none of the player's and of each other request of his still to do, which
 * stays open.
 */
export async function tieResult(
  db: Database,
  request: RequestDetail,
  result: Pick<ResearchResult, 'reference' | 'player'>,
): Promise<Tie> {
  const designated = await requestByReference(db, result.reference);
  if (designated !== undefined && designated.id !== request.id) {
    return otherRequestOf(request, designated);
  }
  const found = findPlayer(await namedPlayers(db), result.player);
  if (found === undefined) {
    return { ok: false, error: { kind: 'player_not_found' }, offer: null };
  }
  const { player } = found;
  const requests = await requestsOfPlayer(db, player.id);
  if (player.id !== request.player.id) {
    return otherPlayerOf(request, player, requests);
  }
  const otherRequests = requests.filter(({ id }) => id !== request.id);
  const warnings = warningsOf(player, result.player.name, otherRequests);
  const isTied = designated !== undefined && (found.isById || result.player.id === undefined);
  const attachment = isTied ? null : await attachmentOf(db, result.player, otherRequests);
  return { ok: true, warnings, attachment };
}

/**
 * Why a pasted text is refused whole (IMP-02, IMP-04 to IMP-07, IMP-09): its blocking
 * errors, the warnings found on the way, what the owner may open instead and what a
 * recovered cut says.
 */
export type TieRefusal = Readonly<{
  errors: readonly BlockingError[];
  resultWarnings: readonly ResultWarning[];
  offer: TieOffer | null;
  recovery: TruncationRecovery | undefined;
}>;

/** A result read and tied to its request (IMP-04 to IMP-09), with the types it was asked. */
export type Tied = Readonly<{
  result: ResearchResult;
  resultWarnings: readonly ResultWarning[];
  recovery: TruncationRecovery | undefined;
  tie: Extract<Tie, Readonly<{ ok: true }>>;
  requestedIds: readonly string[];
}>;

/**
 * Reads a text pasted from `request` and ties it (IMP-02, IMP-04 to IMP-09, CL-IMP-27,
 * CL-IMP-32): a text over `maxMegabytes` in UTF-8, a result that cannot be read, or one
 * that does not tie to the request and its player is refused whole, at the first that
 * fails. The result is read against the types the request asked.
 */
export async function readAndTie(
  db: Database,
  request: RequestDetail,
  { text, maxMegabytes }: Readonly<{ text: string; maxMegabytes: number }>,
): Promise<Result<Tied, TieRefusal>> {
  const size = checkPastedTextSize(text, maxMegabytes);
  if (!size.ok) {
    return err({ errors: [size.error], resultWarnings: [], offer: null, recovery: undefined });
  }
  const requestedIds = request.types
    .filter(({ isRequested }) => isRequested)
    .map(({ eventTypeId }) => eventTypeId);
  const read = readResult(text, requestedIds);
  const { resultWarnings, recovery } = read;
  if (!read.ok) {
    return err({ errors: read.errors, resultWarnings, offer: null, recovery });
  }
  const tie = await tieResult(db, request, read.result);
  return tie.ok
    ? ok({ result: read.result, resultWarnings, recovery, tie, requestedIds })
    : err({ errors: [tie.error], resultWarnings, offer: tie.offer, recovery });
}

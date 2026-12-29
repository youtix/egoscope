'use server';

import { refresh } from 'next/cache';
import { redirect } from 'next/navigation';

import { requireSession } from '@/lib/auth';
import { getDb, transaction } from '@/lib/db';
import { fetchProgress, namesToSearch, searchCandidates, teams } from '@/lib/games';
import { paths } from '@/lib/navigation';
import { normalizeName, sharedVariants } from '@/lib/players';
import { requestRun } from '@/lib/scheduler';
import { candidateLine, variantErrors } from '@/lib/screen-parts';
import { registry } from '@/lib/tasks';
import { formatCount, sentence } from '@/lib/wording';

import { addPlayerIn } from './addition';
import { additionOf, IDENTITY_FIELD, keptStateOf, NAME_FIELD, TEAM_FIELD } from './schema';

import type { Addition, AdditionRefusal, AdditionSaved } from './addition';
import type { CandidateSearch } from './candidate-list';
import type { AddPlayerState, KeptState } from './schema';
import type { Database, DatabaseError } from '@/lib/db';
import type { AddFieldErrors, SharedVariant } from '@/lib/players';
import type { FieldErrors } from '@/lib/ui';

/** What a refused save shows beside what the form keeps. */
type ShownRefusal = Pick<AddPlayerState, 'errors' | 'message' | 'followedPage'>;

/**
 * Sends a device without an open session back to the screen, whose guard sends it to the
 * login page (IHM-10, TRV-58): a Server Action is a public endpoint, so it checks the
 * session before anything else.
 */
async function requireOwner(): Promise<void> {
  const session = await requireSession(paths.newPlayer());
  if (!session.ok) {
    redirect(paths.newPlayer());
  }
}

/** The answer when the player cannot be added now, or to a form that no screen sends. */
const notAdded = (): ShownRefusal => ({ message: sentence('players.playerNotStored') });

/** The names of the addition that other followed players already have (JOU-09, CL-JOU-04). */
async function sharedNamesOf(
  db: Database,
  { displayName, variants }: Addition,
): Promise<readonly SharedVariant[]> {
  return sharedVariants(db, [...new Set([displayName, ...variants.map(({ text }) => text)])]);
}

/** One key per shared name, compared as names are (CL-JOU-13), and player who has it. */
const flagOf = ({ text, playerId }: SharedVariant): string => `${playerId} ${normalizeName(text)}`;

/** `kept` with the shared names that the answer shows, which no later save warns about. */
function showing(kept: KeptState, shared: readonly SharedVariant[]): KeptState {
  return {
    search: kept.search,
    sharedNames: shared.map(({ text, displayName, playerId }) => ({
      text,
      displayName,
      page: paths.player(playerId),
    })),
    flagged: [...new Set([...kept.flagged, ...shared.map((name) => flagOf(name))])],
  };
}

/**
 * The candidates of the stored directory for the name and the spelling variants, never the
 * nicknames (CL-STA-32): those to choose from, apart from those already followed (CL-JOU-04).
 */
async function candidatesFor(
  db: Database,
  { displayName, variants }: Addition,
): Promise<CandidateSearch> {
  const spellings = variants.filter(({ kind }) => kind === 'spelling').map(({ text }) => text);
  const [candidates, currentTeams] = await Promise.all([
    searchCandidates(db, namesToSearch(displayName, spellings)),
    teams(db),
  ]);
  const teamNames = new Map(
    currentTeams.map((team) => [team.teamId, sentence('interface.teamName', team)]),
  );
  return {
    status: 'searched',
    choices: candidates
      .filter(({ followedAs }) => followedAs === null)
      .map((candidate) => ({
        value: candidate.sourcePlayerRef,
        label: candidateLine(candidate, teamNames),
      })),
    followed: candidates.flatMap((candidate) =>
      candidate.followedAs === null
        ? []
        : {
            line: candidateLine(candidate, teamNames),
            page: paths.player(candidate.followedAs.playerId),
          },
    ),
  };
}

/** The errors of the refused fields, in the order of the form (JOU-08, CL-JOU-13, CL-JOU-20). */
function fieldErrorsOf({ displayName, variants, currentTeamId }: AddFieldErrors): FieldErrors {
  return {
    ...(displayName !== undefined && { [NAME_FIELD]: sentence('players.nameRequired') }),
    ...variantErrors(variants ?? []),
    ...(currentTeamId !== undefined && {
      [TEAM_FIELD]: sentence(
        currentTeamId === 'required' ? 'players.teamRequired' : 'players.teamUnknown',
      ),
    }),
  };
}

/** What the form shows of a save that wrote nothing (JOU-05, CA-JOU-08). */
function refusalOf(error: AdditionRefusal | DatabaseError): ShownRefusal {
  if (typeof error === 'string') {
    return notAdded();
  }
  if (error.kind === 'maximum_reached') {
    return { message: sentence('players.fullList', { max: formatCount(error.maxActive) }) };
  }
  if (error.kind === 'invalid_fields') {
    return { errors: fieldErrorsOf(error.fields) };
  }
  if (error.kind === 'unknown_identity') {
    return { errors: { [IDENTITY_FIELD]: sentence('players.identityUnknown') } };
  }
  if (error.kind === 'already_followed') {
    return {
      message: sentence('players.identityFollowed', { player: error.displayName }),
      followedPage: paths.player(error.playerId),
    };
  }
  return notAdded();
}

/**
 * What follows the commit: the device reads again every screen that it kept, the players list
 * and Home among them, and the runs that the addition calls for are asked for, whose answers
 * change nothing here.
 */
async function followCommit(db: Database, { runs }: AdditionSaved): Promise<void> {
  refresh();
  for (const run of runs) {
    await requestRun(db, registry(), run);
  }
}

/**
 * Searches the stored player directory for the player being added, for an open session only
 * (JOU-10, STA-03, TRV-58), and flags the names shared with other followed players (JOU-09).
 * Until the installation's read has finished it says that the directory is loading, and
 * still flags them (CL-STA-29). It writes nothing.
 */
export async function findCandidates(
  previous: AddPlayerState,
  formData: FormData,
): Promise<AddPlayerState> {
  await requireOwner();
  const kept = keptStateOf(previous);
  const addition = additionOf(formData);
  const database = await getDb();
  if (addition === undefined || !database.ok) {
    return { ...kept, ...notAdded() };
  }
  const { db } = database;
  const [progress, shared] = await Promise.all([fetchProgress(db), sharedNamesOf(db, addition)]);
  const isDirectoryRead = progress.ok && progress.value.isFinished;
  return {
    ...showing(kept, shared),
    search: isDirectoryRead ? await candidatesFor(db, addition) : { status: 'loading' },
  };
}

/**
 * Adds the player, for an open session only (IHM-66, JOU-07, JOU-10, TRV-58). A name shared
 * with another followed player that this form has not shown yet is shown first, and nothing
 * is written; the next save passes (JOU-09, CL-JOU-04). The addition is one transaction,
 * and the player's page opens once it has committed. A refusal writes nothing, asks for no
 * run and keeps the owner's input, with what to put right: the maximum and its ways out
 * (JOU-05), the fields, or the player who already has this identity (CA-JOU-08).
 */
export async function addPlayer(
  previous: AddPlayerState,
  formData: FormData,
): Promise<AddPlayerState> {
  await requireOwner();
  const kept = keptStateOf(previous);
  const addition = additionOf(formData);
  const database = await getDb();
  if (addition === undefined || !database.ok) {
    return { ...kept, ...notAdded() };
  }
  const shared = await sharedNamesOf(database.db, addition);
  const shown = showing(kept, shared);
  if (shared.some((name) => !kept.flagged.includes(flagOf(name)))) {
    return { ...shown, message: sentence('players.checkSharedNames') };
  }
  const saved = await transaction(async (tx) => addPlayerIn(tx, addition));
  if (!saved.ok) {
    return { ...shown, ...refusalOf(saved.error) };
  }
  await followCommit(database.db, saved.value);
  redirect(paths.player(saved.value.playerId));
}

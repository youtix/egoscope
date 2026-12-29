'use server';

import { refresh } from 'next/cache';
import { redirect } from 'next/navigation';

import { requireSession } from '@/lib/auth';
import { previewBirthdayChange, requestDerivation } from '@/lib/calendar-events';
import { getDb, transaction } from '@/lib/db';
import { paths } from '@/lib/navigation';
import { enterTeamChange, updateIdentity } from '@/lib/players';
import { ok } from '@/lib/result';
import { requestRun } from '@/lib/scheduler';
import { registry } from '@/lib/tasks';
import { sentence } from '@/lib/wording';

import {
  BIRTHDAY_FIELD,
  identityInputOf,
  isPossibleBirthday,
  isSameBirthday,
  NAME_FIELD,
  stateInputOf,
  variantField,
} from './schema';

import type { IdentityFormState, IdentityInput, SharedName, StateInput } from './schema';
import type { DerivationRefusal, FullCause } from '@/lib/calendar-events';
import type { Database, DatabaseError, Transaction } from '@/lib/db';
import type {
  Birthday,
  IdentityFieldErrors,
  IdentityRefusal,
  PlayerDetail,
  SharedVariant,
} from '@/lib/players';
import type { Result } from '@/lib/result';
import type { FieldErrors } from '@/lib/ui';

/** What a committed save tells the action: the names he shares, and whether it recorded a derivation request. */
type Saved = Readonly<{ sharedVariants: readonly SharedVariant[]; derivationRequested: boolean }>;

/** Why a save wrote nothing. */
type SaveRefusal = IdentityRefusal | DerivationRefusal | DatabaseError;

/**
 * Sends a device without an open session back to the screen, whose guard sends it to the
 * login page, or to "Choose your password", with this screen to come back to (IHM-10,
 * TRV-58): a Server Action is a public endpoint, so it checks the session before anything
 * else (module map section 1.5).
 */
async function requireOwner(playerId: string): Promise<void> {
  const session = await requireSession(paths.editPlayer(playerId));
  if (!session.ok) {
    redirect(paths.editPlayer(playerId));
  }
}

/** What the next state keeps of `previous`: the player, what the form showed, the preview and a change made elsewhere. */
function kept(previous: IdentityFormState): IdentityFormState {
  const { playerId, shown, preview, current } = previous;
  return {
    playerId,
    shown,
    ...(preview !== undefined && { preview }),
    ...(current !== undefined && { current }),
  };
}

/** The answer to a save that cannot be made now, or to a state or form that no screen sends. */
function notStored(previous: IdentityFormState): IdentityFormState {
  return { ...kept(previous), message: sentence('players.identityNotStored') };
}

/**
 * Whether the birthday sent asks for its preview first (CL-JOU-16): it differs from the one
 * that the form showed and from the one last previewed, and its month has its day, since a
 * day that no month has is refused by the save.
 */
function requiresPreview(target: StateInput, birthday: Birthday | null): boolean {
  return (
    !isSameBirthday(birthday, target.shown.birthday) &&
    (target.preview === undefined || !isSameBirthday(birthday, target.preview.birthday)) &&
    (birthday === null || isPossibleBirthday(birthday))
  );
}

/**
 * The preview step (CL-JOU-16, CL-TAX-19): the events and cases that the birthday sent would
 * add and drop, read and written nowhere, which the form shows above the owner's kept input
 * until its next submission saves. It judges no version: a stale form gets the preview
 * first, then the notice of CL-IHM-18 at its save.
 */
async function previewed(
  db: Database,
  previous: IdentityFormState,
  birthday: Birthday | null,
): Promise<IdentityFormState> {
  const preview = await previewBirthdayChange(db, previous.playerId, birthday);
  return preview.ok
    ? { ...kept(previous), preview: { birthday, counts: preview.value } }
    : { ...kept(previous), message: sentence('interface.itemNoLongerExists') };
}

/** Records a full calendar derivation of `playerId` for each of `causes`, in `tx` (CL-TAX-19). */
async function requestFullDerivations(
  tx: Transaction,
  playerId: string,
  causes: readonly FullCause[],
): Promise<Result<undefined, DerivationRefusal>> {
  for (const cause of causes) {
    const requested = await requestDerivation(tx, { kind: 'full', player: playerId, cause });
    if (!requested.ok) {
      return requested;
    }
  }
  return ok(undefined);
}

/**
 * Enters the team chosen when it is not the one that the form showed (CL-JOU-03, CL-JOU-20),
 * "Without team" being a release: whether a team change was entered. A team that is his
 * already, which another save gave him, enters nothing and is no refusal.
 */
async function hasEnteredTeam(
  tx: Transaction,
  target: StateInput,
  teamId: number | null,
): Promise<boolean> {
  if (teamId === target.shown.teamId) {
    return false;
  }
  const entered = await enterTeamChange(tx, target.playerId, teamId);
  return entered.ok;
}

/**
 * The save of module map section 1.7, "Edit a player's identity", in the transaction `tx`
 * (JOU-12, CL-JOU-03, CL-TAX-19): the identity, then the entry of another team chosen, then a
 * full derivation with the cause `birthday_changed` when the birthday changed and one with
 * the cause `team_change_entered` when a team change was entered, which joins the pending
 * request of the first. The map requests the birthday's derivation before the team entry;
 * the table holds the same one pending request either way.
 */
async function saveIn(
  tx: Transaction,
  target: StateInput,
  input: IdentityInput,
): Promise<Result<Saved, IdentityRefusal | DerivationRefusal>> {
  const { displayName, variants, birthday, teamId } = input;
  const updated = await updateIdentity(tx, target.playerId, {
    displayName,
    variants,
    birthday,
    expectedVersion: target.shown.version,
  });
  if (!updated.ok) {
    return updated;
  }
  const { birthdayChanged, sharedVariants } = updated.value;
  const isTeamEntered = await hasEnteredTeam(tx, target, teamId);
  const causes: readonly FullCause[] = [
    ...(birthdayChanged ? (['birthday_changed'] as const) : []),
    ...(isTeamEntered ? (['team_change_entered'] as const) : []),
  ];
  const requested = await requestFullDerivations(tx, target.playerId, causes);
  return requested.ok ? ok({ sharedVariants, derivationRequested: causes.length > 0 }) : requested;
}

/**
 * What follows the commit of a save. The device drops the screens that it keeps with what
 * they showed before the save, this one included, so that a return to one of them by Back
 * reads it again (JOU-12). The calendar derivation is asked to run when the save recorded a
 * derivation request (CL-TAX-19); its answer, a task not active included, changes nothing of
 * what the form shows: the request stays recorded for the next run.
 */
async function followCommit(db: Database, saved: Saved): Promise<void> {
  refresh();
  if (saved.derivationRequested) {
    await requestRun(db, registry(), 'calendar-derivation');
  }
}

/** The names he shares with other followed players, with the page of each of them (JOU-09). */
function sharedNamesOf(sharedVariants: readonly SharedVariant[]): readonly SharedName[] {
  return sharedVariants.map(({ text, playerId, displayName }) => ({
    text,
    displayName,
    page: paths.player(playerId),
  }));
}

/** The errors of the refused fields, under the names of their fields, in their order (JOU-08, CL-JOU-13, CL-JOU-17). */
function fieldErrorsOf(fields: IdentityFieldErrors): FieldErrors {
  const variants = (fields.variants ?? []).map(({ index, problem }): [string, string] => [
    variantField(index, 'text'),
    sentence(problem === 'required' ? 'players.variantRequired' : 'players.variantDuplicate'),
  ]);
  return {
    ...(fields.displayName !== undefined && { [NAME_FIELD]: sentence('players.nameRequired') }),
    ...Object.fromEntries(variants),
    ...(fields.birthday !== undefined && {
      [BIRTHDAY_FIELD]: sentence('players.impossibleBirthday'),
    }),
  };
}

/**
 * The form after a stale save: the player as he now stands, beside the owner's kept input,
 * and his version for the next save (CL-IHM-18). A preview made from a birthday that has
 * changed elsewhere since is dropped, so that the change saved is always the one whose
 * counts the owner saw (CL-JOU-16).
 */
function changedElsewhere(previous: IdentityFormState, current: PlayerDetail): IdentityFormState {
  const { displayName, birthday, currentTeamId: teamId } = current;
  const variants = current.variants.map(({ kind, text, isAmbiguous }) => ({
    kind,
    text,
    isAmbiguous,
  }));
  const { preview, ...rest } = kept(previous);
  const isPreviewCurrent = isSameBirthday(birthday, previous.shown.birthday);
  return {
    ...rest,
    ...(preview !== undefined && isPreviewCurrent && { preview }),
    shown: { version: current.rowVersion, birthday, teamId },
    current: { displayName, variants, birthday, teamId },
  };
}

/** What the form shows of a save that wrote nothing (CL-IHM-18, CL-IHM-19). */
function refused(previous: IdentityFormState, error: SaveRefusal): IdentityFormState {
  if (typeof error === 'string') {
    return notStored(previous);
  }
  switch (error.kind) {
    case 'database-not-configured': {
      return notStored(previous);
    }
    case 'no_longer_exists': {
      return { ...kept(previous), message: sentence('interface.itemNoLongerExists') };
    }
    case 'changed_elsewhere': {
      return changedElsewhere(previous, error.current);
    }
    case 'invalid_fields': {
      return { ...kept(previous), errors: fieldErrorsOf(error.fields) };
    }
  }
}

/**
 * Saves the identity of a followed player from the edit screen (JOU-09, JOU-12, CL-JOU-03,
 * CL-JOU-16, CL-JOU-20, CL-TAX-19), for an open session only (TRV-58). A birthday that
 * differs from the one shown and from the one last previewed is previewed first, and
 * nothing is written. Otherwise the identity, the derivations it calls for and the team
 * change chosen are one transaction, committed together or not at all; once it has
 * committed with a derivation request, the calendar derivation is asked to run, whose
 * answer changes nothing of what the form shows. A save that shares none of his names with
 * another followed player opens his page; one that does stays here and names those players
 * (JOU-09). After either, the device reads again every screen that it kept. A refusal keeps
 * the owner's input, with the errors of its fields, the player as he now stands (CL-IHM-18),
 * or that he no longer exists (CL-IHM-19).
 */
export async function saveIdentity(
  previous: IdentityFormState,
  formData: FormData,
): Promise<IdentityFormState> {
  await requireOwner(previous.playerId);
  const target = stateInputOf(previous);
  const input = identityInputOf(formData);
  const database = await getDb();
  if (target === undefined || input === undefined || !database.ok) {
    return notStored(previous);
  }
  if (requiresPreview(target, input.birthday)) {
    return previewed(database.db, previous, input.birthday);
  }
  const saved = await transaction(async (tx) => saveIn(tx, target, input));
  if (!saved.ok) {
    return refused(previous, saved.error);
  }
  await followCommit(database.db, saved.value);
  if (saved.value.sharedVariants.length === 0) {
    redirect(paths.player(target.playerId));
  }
  return { ...kept(previous), saved: { sharedNames: sharedNamesOf(saved.value.sharedVariants) } };
}

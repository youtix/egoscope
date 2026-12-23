'use server';

import { refresh } from 'next/cache';
import { redirect } from 'next/navigation';

import { requireSession } from '@/lib/auth';
import { getDb } from '@/lib/db';
import { activeLot } from '@/lib/env';
import { paths } from '@/lib/navigation';
import { listRegistry, resetParam, setParam, valueFromForm } from '@/lib/params';
import { requestRun } from '@/lib/scheduler';
import { requestRecalculation } from '@/lib/sensitivity';
import { registry } from '@/lib/tasks';
import { sentence } from '@/lib/wording';

import { END_FIELD, parameterFormOf, VALUE_FIELD } from './schema';

import type { ParameterForm, SaveState } from './schema';
import type { Transaction } from '@/lib/db';
import type { OverridableKey, RegistryRow, Saved, SaveRefusal, Setting } from '@/lib/params';
import type { Result } from '@/lib/result';

/** A row of the registry that this screen edits: it holds a value, set here. */
type EditableRow = Extract<RegistryRow, Readonly<{ setting: Setting }>>;

/** What a submission gives: the state of its form, and whether it recorded a recalculation job. */
type Outcome = Readonly<{ state: SaveState; hasRecalculation: boolean }>;

/** A submission of the screen: the row it changes, its form as read, and the form's fields. */
type Submission = Readonly<{ row: EditableRow; form: ParameterForm; formData: FormData }>;

/** The work of one submission on its row, in the transaction of the submission. */
type Operation = (tx: Transaction, submission: Submission) => Promise<Outcome>;

/** The answer of the parameters to a save or a restore, and where a refusal of its value shows. */
type Answer = Readonly<{
  answer: Result<Saved, SaveRefusal<OverridableKey>>;
  placed: (explanation: string) => SaveState;
}>;

/**
 * The answer to a submission that cannot be made: the database does not answer, or the form
 * is not one that this screen sends, for a parameter that it edits.
 */
const notSaved = (): SaveState => ({ message: sentence('interface.settingNotSaved') });

const refused = (state: SaveState): Outcome => ({ state, hasRecalculation: false });

/**
 * Sends a device without an open session back to the screen, whose guard sends it to the
 * login page, or to "Choose your password", with this screen to come back to (IHM-10,
 * TRV-58): a Server Action is a public endpoint, so it checks the session before anything
 * else (module map section 1.5).
 */
async function requireOwner(): Promise<void> {
  const session = await requireSession(paths.parameters());
  if (!session.ok) {
    redirect(paths.parameters());
  }
}

/**
 * The row of `key` that this screen edits, read from the registry of the active lot: none for
 * a key of no parameter, a Lot 2 parameter while only Lot 1 runs, a value set on another
 * screen or the valueless criterion switch (CL-IHM-23, CL-TRV-17).
 */
async function editableRow(tx: Transaction, key: string): Promise<EditableRow | undefined> {
  const rows = await listRegistry(tx, activeLot());
  return rows.find(
    (row): row is EditableRow => row.key === key && row.setting !== null && row.editedOn === null,
  );
}

/**
 * What a save or a restore of `row` answered: once it changed a parameter that affects
 * calculations, the full recalculation job of module map section 1.7, recorded in the same
 * transaction (SEN-34, CL-TRV-17); refused for its value, the explanation that states the
 * bounds, placed by `placed` (CL-TRV-16); refused because the setting changed elsewhere, the
 * setting as it now stands, read again in the same transaction, whose lock keeps it as the
 * refusal found it (CL-IHM-18).
 */
async function outcomeOf(
  tx: Transaction,
  row: EditableRow,
  { answer, placed }: Answer,
): Promise<Outcome> {
  if (answer.ok) {
    const hasRecalculation = answer.value.changed && row.affectsCalculations;
    if (hasRecalculation) {
      await requestRecalculation(tx, { kind: 'full' }, 'parameter_change');
    }
    return { state: { saved: true }, hasRecalculation };
  }
  if (answer.error.kind !== 'changed_elsewhere') {
    return refused(placed(answer.error.explanation));
  }
  const standing = await editableRow(tx, row.key);
  if (standing === undefined) {
    throw new Error(`The row of ${row.key} went away inside the transaction that read it.`);
  }
  const { version, written } = standing.setting;
  return refused({ current: { version, written } });
}

/**
 * Saves the value of the form's controls as the owner's value of `row`: read by the
 * parameters' own reader, which judges it against the fixed bounds of its key, then saved
 * with the version that the screen showed (TRV-35, CL-TRV-16). A value that the reader
 * refuses is refused beside its field whatever the version, since no state of the
 * installation could take it: a stale form that sends one keeps its input, and its next
 * readable value meets the changed-elsewhere refusal of the save (CL-IHM-18).
 */
const save: Operation = async (tx, { row, form, formData }) => {
  const entered =
    row.setting.input.kind === 'time_range'
      ? [formData.get(VALUE_FIELD), formData.get(END_FIELD)]
      : [formData.get(VALUE_FIELD)];
  const value = valueFromForm(row.key, entered);
  if (!value.ok) {
    return refused({ errors: { [VALUE_FIELD]: value.error.explanation } });
  }
  const answer = await setParam(tx, {
    key: row.key,
    value: value.value,
    expectedVersion: form.version,
  });
  return outcomeOf(tx, row, {
    answer,
    placed: (explanation) => ({ errors: { [VALUE_FIELD]: explanation } }),
  });
};

/** Restores the default of `row`, a quota limit to "not entered" (TRV-35, CL-TRV-12). */
const restore: Operation = async (tx, { row, form }) => {
  const answer = await resetParam(tx, { key: row.key, expectedVersion: form.version });
  return outcomeOf(tx, row, { answer, placed: (explanation) => ({ message: explanation }) });
};

/**
 * Runs `operation` on the parameter that the form names, in one transaction, once the
 * session is checked; after its commit, a recorded recalculation job is started at once
 * (C-38), and a submission that went through reads the screen again.
 */
async function submit(formData: FormData, operation: Operation): Promise<SaveState> {
  await requireOwner();
  const form = parameterFormOf(formData);
  if (form === undefined) {
    return notSaved();
  }
  const database = await getDb();
  if (!database.ok) {
    return notSaved();
  }
  const { state, hasRecalculation } = await database.db.transaction(async (tx) => {
    const row = await editableRow(tx, form.key);
    return row === undefined ? refused(notSaved()) : operation(tx, { row, form, formData });
  });
  if (hasRecalculation) {
    // The job waits for the recalculation task's next pass if the run cannot start now.
    await requestRun(database.db, registry(), 'recalculation');
  }
  if (state.saved === true) {
    refresh();
  }
  return state;
}

/**
 * Saves a parameter of the parameters screen (TRV-35, CA-TRV-11, module map section 1.7):
 * its value, refused out of its bounds with them in the explanation (CL-TRV-16), then for
 * a parameter that affects calculations a full recalculation in the same transaction; the
 * parameters journal the change with its old and new value.
 */
export async function saveParameter(_previous: SaveState, formData: FormData): Promise<SaveState> {
  return submit(formData, save);
}

/**
 * Restores the default of a parameter of the parameters screen (TRV-35), journaled like a
 * save, with the same full recalculation for a parameter that affects calculations.
 */
export async function restoreDefault(_previous: SaveState, formData: FormData): Promise<SaveState> {
  return submit(formData, restore);
}

'use server';

import { refresh } from 'next/cache';
import { redirect } from 'next/navigation';

import { requireSession } from '@/lib/auth';
import { transaction } from '@/lib/db';
import { activeLot } from '@/lib/env';
import { paths } from '@/lib/navigation';
import { discardRefused } from '@/lib/notifications';
import { listRegistry, resetParam, setParam, valueFromForm } from '@/lib/params';
import { err, ok } from '@/lib/result';
import { sentence } from '@/lib/wording';

import { END_FIELD, notificationFormOf, VALUE_FIELD } from './schema';

import type { NotificationForm, SaveState } from './schema';
import type { Transaction } from '@/lib/db';
import type { RegistryRow, Saved, SaveRefusal, Setting } from '@/lib/params';
import type { Err, Result } from '@/lib/result';

type Key = NotificationForm['key'];

/** A row of the registry that holds a setting: every row but the valueless criterion switch. */
type SettingRow = Extract<RegistryRow, Readonly<{ setting: Setting }>>;

/** A submission of the screen: the row it changes, its form as read, and the form's fields. */
type Submission = Readonly<{ row: SettingRow; form: NotificationForm; formData: FormData }>;

/** What one submission asks of the parameters, in the transaction of the submission. */
type Operation = (
  tx: Transaction,
  submission: Submission,
) => Promise<Result<Saved, SaveRefusal<Key>>>;

/** A submission that the form shows as refused, with the state that it then holds. */
type Refused = Readonly<{ kind: 'refused'; state: SaveState }>;

const refused = (state: SaveState): Err<Refused> => err({ kind: 'refused', state });

/**
 * The answer to a submission that cannot be made: the database does not answer, the form is
 * not one that this screen sends, or the active lot does not have the setting.
 */
const notSaved = (): SaveState => ({ message: sentence('interface.settingNotSaved') });

/**
 * Sends a device without an open session back to the screen, whose guard sends it to the
 * login page, or to "Choose your password", with this screen to come back to (IHM-10,
 * TRV-58): a Server Action is a public endpoint, so it checks the session before anything
 * else (module map section 1.5).
 */
async function requireOwner(): Promise<void> {
  const session = await requireSession(paths.notifications());
  if (!session.ok) {
    redirect(paths.notifications());
  }
}

/** The row of `key` in the registry of the active lot: none while the lot is 1 (IHM-16). */
async function rowOf(tx: Transaction, key: Key): Promise<SettingRow | undefined> {
  const rows = await listRegistry(tx, activeLot());
  return rows.find((row): row is SettingRow => row.key === key);
}

/**
 * What the form shows of a refusal: for a value, beside its field the explanation that
 * states the bounds (CL-TRV-16); for a setting changed elsewhere, the setting as it now
 * stands, read again in the same transaction, whose lock keeps it as the refusal found it
 * (CL-IHM-18).
 */
async function refusedState(
  tx: Transaction,
  key: Key,
  refusal: SaveRefusal<Key>,
): Promise<SaveState> {
  if (refusal.kind !== 'changed_elsewhere') {
    return { errors: { [VALUE_FIELD]: refusal.explanation } };
  }
  const standing = await rowOf(tx, key);
  if (standing === undefined) {
    throw new Error(`The row of ${key} went away inside the transaction that read it.`);
  }
  const { version, written } = standing.setting;
  return { current: { version, written } };
}

/**
 * Saves the value of the form's controls, read by the parameters' own reader, which judges
 * it against the bounds of its key (TRV-35, CL-TRV-16), with the version that the screen
 * showed.
 */
const save: Operation = async (tx, { row, form, formData }) => {
  const entered =
    row.setting.input.kind === 'time_range'
      ? [formData.get(VALUE_FIELD), formData.get(END_FIELD)]
      : [formData.get(VALUE_FIELD)];
  const value = valueFromForm(form.key, entered);
  return value.ok
    ? setParam(tx, { key: form.key, value: value.value, expectedVersion: form.version })
    : value;
};

/** Restores the default of the setting (TRV-35). */
const restore: Operation = async (tx, { form }) =>
  resetParam(tx, { key: form.key, expectedVersion: form.version });

/**
 * Runs `operation` on the setting that the form names, in the transaction `tx`. Once the
 * value changed, the messages that the settings now refuse are abandoned in the same
 * transaction (TEL-25, TEL-26, CL-TEL-20). A refusal is a failure, which stores nothing.
 */
async function changeSetting(
  tx: Transaction,
  { form, formData }: Omit<Submission, 'row'>,
  operation: Operation,
): Promise<Result<undefined, Refused>> {
  const row = await rowOf(tx, form.key);
  if (row === undefined) {
    return refused(notSaved());
  }
  const answer = await operation(tx, { row, form, formData });
  if (!answer.ok) {
    return refused(await refusedState(tx, form.key, answer.error));
  }
  if (answer.value.changed) {
    await discardRefused(tx);
  }
  return ok(undefined);
}

/**
 * Runs `operation` once the session is checked and the form is read, in one transaction;
 * after its commit, a submission that went through reads the screen again.
 */
async function submit(formData: FormData, operation: Operation): Promise<SaveState> {
  await requireOwner();
  const form = notificationFormOf(formData);
  if (form === undefined) {
    return notSaved();
  }
  const result = await transaction(async (tx) => changeSetting(tx, { form, formData }, operation));
  if (result.ok) {
    refresh();
    return { saved: true };
  }
  return result.error.kind === 'refused' ? result.error.state : notSaved();
}

/**
 * Saves one notification setting (TEL-27, TRV-35), refused out of its bounds with them in the
 * explanation (CL-TRV-16); the parameters journal the change with its old and new value.
 */
export async function saveNotificationSetting(
  _previous: SaveState,
  formData: FormData,
): Promise<SaveState> {
  return submit(formData, save);
}

/** Restores the default of one notification setting (TRV-35), journaled like a save. */
export async function restoreNotificationDefault(
  _previous: SaveState,
  formData: FormData,
): Promise<SaveState> {
  return submit(formData, restore);
}

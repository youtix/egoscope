'use server';

import { refresh } from 'next/cache';
import { redirect } from 'next/navigation';

import { requireSession } from '@/lib/auth';
import { getDb } from '@/lib/db';
import { paths } from '@/lib/navigation';
import { setParam } from '@/lib/params';
import { isTimeZone } from '@/lib/time';
import { sentence } from '@/lib/wording';

import { ADDRESS_FIELD, VERSION_FIELD, ZONE_FIELD } from './form-fields';

import type { SaveState } from './form-fields';
import type { ParamChange } from '@/lib/params';

type DisplayKey = 'display.timeZone' | 'display.researchToolUrl';

// A version that a screen can have shown: a count of saves, which the integer column of
// a setting's version holds up to 2^31 - 1.
const VERSION = /^(?:0|[1-9]\d{0,9})$/u;
const MAX_VERSION = 2_147_483_647;

/**
 * The answer to a save that cannot be made now: the database does not answer, or the form
 * is not one that this screen sends, which is refused before anything is read.
 */
const notSaved = (): SaveState => ({ message: sentence('interface.settingNotSaved') });

/**
 * Sends a device without an open session back to the screen, whose guard sends it to the
 * login page, or to "Choose your password", with this screen to come back to (IHM-10,
 * TRV-58): a Server Action is a public endpoint, so it checks the session before anything
 * else (module map section 1.5).
 */
async function requireOwner(): Promise<void> {
  const session = await requireSession(paths.display());
  if (!session.ok) {
    redirect(paths.display());
  }
}

/** The version that the form sends back, or undefined when it sends none that a screen shows. */
function versionOf(formData: FormData): number | undefined {
  const version = formData.get(VERSION_FIELD);
  if (typeof version !== 'string' || !VERSION.test(version)) {
    return undefined;
  }
  const number = Number(version);
  return number <= MAX_VERSION ? number : undefined;
}

/**
 * Saves `change` through the parameters (TRV-35, CL-IHM-18), which journal it and, for the
 * zone, drop the wake plan: saved, the screen reads its settings again; refused, the form
 * keeps the owner's input and shows why, in the field `field` for a value outside the
 * bounds, with the bounds (CL-TRV-16), or beside the setting as it now stands.
 */
async function save<K extends DisplayKey>(
  change: ParamChange<K>,
  field: string,
): Promise<SaveState> {
  const database = await getDb();
  if (!database.ok) {
    return notSaved();
  }
  const saved = await database.db.transaction(async (tx) => setParam(tx, change));
  if (saved.ok) {
    refresh();
    return { saved: true };
  }
  const refusal = saved.error;
  return refusal.kind === 'changed_elsewhere'
    ? { current: refusal.current }
    : { errors: { [field]: refusal.explanation } };
}

/**
 * Saves the owner's zone that the announcement of the new schedules confirmed (IHM-14,
 * TRV-27, CL-IHM-05): a zone of the time-zone database, with the version the screen showed.
 */
export async function saveTimeZone(_previous: SaveState, formData: FormData): Promise<SaveState> {
  await requireOwner();
  const zone = formData.get(ZONE_FIELD);
  const version = versionOf(formData);
  if (typeof zone !== 'string' || version === undefined) {
    return notSaved();
  }
  if (!isTimeZone(zone)) {
    return { errors: { [ZONE_FIELD]: sentence('interface.chooseListedZone') } };
  }
  return save({ key: 'display.timeZone', value: zone, expectedVersion: version }, ZONE_FIELD);
}

/**
 * Saves the research tool address (IHM-44): empty, which clears it, or an https address of
 * at most 2,000 characters, whose bounds the refusal of the parameters states (CL-TRV-16).
 */
export async function saveResearchToolAddress(
  _previous: SaveState,
  formData: FormData,
): Promise<SaveState> {
  await requireOwner();
  const address = formData.get(ADDRESS_FIELD);
  const version = versionOf(formData);
  return typeof address === 'string' && version !== undefined
    ? save(
        { key: 'display.researchToolUrl', value: address, expectedVersion: version },
        ADDRESS_FIELD,
      )
    : notSaved();
}

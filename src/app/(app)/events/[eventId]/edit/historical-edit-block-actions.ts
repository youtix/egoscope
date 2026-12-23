'use server';

import { redirect } from 'next/navigation';

import { requireSession } from '@/lib/auth';
import { getDb } from '@/lib/db';
import { logger } from '@/lib/log';
import { paths } from '@/lib/navigation';
import { sentence } from '@/lib/wording';

import { failed, save } from './historical-edit-block-save';
import { eventIdOf } from './historical-edit-fields';

import type { EditState } from './historical-edit-fields';
import type { ReadyError, SessionRefusal } from '@/lib/auth';
import type { Route } from 'next';

/**
 * A device without an open session goes to the login page, or to the "Choose your
 * password" screen (TRV-58, TRV-57); a server that cannot check sessions is a deployment
 * fault, which the error screen shows.
 */
function refusedSession(refusal: ReadyError | SessionRefusal): never {
  if (refusal.kind === 'log-in' || refusal.kind === 'choose-password') {
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- auth writes the target, a login or choose-password address with its query, as a string, which typed routes cannot check, as guardScreen does
    redirect(refusal.redirect as Route);
  }
  throw new Error(`The server cannot check sessions: ${refusal.kind}.`);
}

/** The event that a correction form shows, and the owner's zone that its page states (CL-IHM-04). */
type ShownEvent = Readonly<{ eventId: number; zone: string }>;

/**
 * Saves the correction that the form of event `eventId` posts (IMP-32, CL-IMP-31,
 * CL-IMP-37, ADR 0015, CL-IHM-18), once the session is checked, through
 * `imports.correctHistorical` in one transaction, with the version that the screen
 * showed and its dates read in `zone`, the owner's zone that it showed them in
 * (CL-IHM-04), whichever zone he has adopted since (CL-IHM-05): once a saved correction is committed, it starts the recalculation that it
 * recorded (CL-SEN-16) and opens the event page; a refused one answers its messages, or
 * the current version of an event changed elsewhere, while the form keeps the owner's
 * input.
 */
export async function correctEventAction(
  { eventId, zone }: ShownEvent,
  previous: EditState,
  formData: FormData,
): Promise<EditState> {
  const session = await requireSession(paths.correctEvent(eventId));
  if (!session.ok) {
    refusedSession(session.error);
  }
  const id = eventIdOf(String(eventId));
  if (id === null) {
    return failed(sentence('interface.itemNoLongerExists'), previous.version);
  }
  const database = await getDb();
  if (!database.ok) {
    logger.error('An event correction could not be saved.', { cause: database.error.kind });
    return failed(sentence('imports.correctionUnavailable'), previous.version);
  }
  return save({ db: database.db, eventId: id, version: previous.version, zone }, formData);
}

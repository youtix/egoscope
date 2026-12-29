'use server';

import { z } from 'zod';

import { requireSession } from '@/lib/auth';
import { getDb } from '@/lib/db';
import { checkDeviceDrafts, discardDraft, getDraft, saveDraft } from '@/lib/drafts';
import { paths } from '@/lib/navigation';
import { toEpochMs } from '@/lib/time';

import type { Database } from '@/lib/db';
import type { DraftCheck, SaveDraftResult, StoredDraft } from '@/lib/device-drafts';

// The largest identifier that the integer column of a request holds.
const MAX_REQUEST_ID = 2_147_483_647;
// The last instant that a date can hold.
const MAX_EPOCH_MS = 8.64e15;

const IMPORT_TARGET = z.object({
  kind: z.literal('research_result'),
  requestId: z.int().min(1).max(MAX_REQUEST_ID),
});
const EXPLORATION_TARGET = z.object({
  kind: z.literal('exploration_response'),
  eventTypeId: z.string().min(1).nullable(),
});
// A device names every copy that it had sent, those of the exploration screens included.
const SENT_COPIES = z.array(z.discriminatedUnion('kind', [IMPORT_TARGET, EXPLORATION_TARGET]));
const UPLOAD = z.object({
  target: IMPORT_TARGET,
  text: z.string(),
  updatedAt: z.int().min(0).max(MAX_EPOCH_MS).transform(toEpochMs),
  knownWithdrawnEventCount: z.int().min(0).nullable(),
});

/**
 * The rejection of an action that cannot be served, which `DraftServer` asks for, so that the
 * device keeps its copy (IHM-42). `reason` names the case alone: Next.js logs the message,
 * which never holds what the device sent (IMP-03, DSN-32).
 */
function notServed(reason: string): Error {
  return new Error(`A draft of the import screen could not be served: ${reason}.`);
}

/**
 * What the device sent, as `schema` reads it. The error of zod stays here, since it can
 * describe the pasted text (DSN-32).
 */
function parsed<T>(schema: z.ZodType<T>, sent: unknown): T {
  const input = schema.safeParse(sent);
  if (!input.success) {
    throw notServed('malformed argument');
  }
  return input.data;
}

/**
 * The database and the device of the open session, asked for in that order (TRV-58). A refused
 * session rejects and never redirects: the paste area calls these actions in the background,
 * and a redirect would take the owner away from the text being typed.
 */
async function openedFor(path: string): Promise<Readonly<{ db: Database; device: string }>> {
  const session = await requireSession(path);
  if (!session.ok) {
    throw notServed(`session refused (${session.error.kind})`);
  }
  const database = await getDb();
  if (!database.ok) {
    throw notServed(`no database (${database.error.kind})`);
  }
  return { db: database.db, device: session.value.device };
}

/**
 * The contact of a device about the copies it had sent, of either kind (IHM-42, CL-DSN-17,
 * CL-DSN-22). Rejects when it cannot be served, and the device then keeps its copies.
 */
export async function checkImportDrafts(sent: unknown): Promise<DraftCheck> {
  const targets = parsed(SENT_COPIES, sent);
  const { db } = await openedFor(paths.backtestRequests());
  return checkDeviceDrafts(db, targets);
}

/**
 * The server copy of the draft of a request, or null when there is none (IHM-42, CL-DSN-17).
 * Rejects when it cannot be served, since null would tell the device that no draft exists.
 */
export async function loadImportDraft(target: unknown): Promise<StoredDraft | null> {
  const draft = parsed(IMPORT_TARGET, target);
  const { db } = await openedFor(paths.importResult(draft.requestId));
  return getDraft(db, draft);
}

/**
 * Keeps the copy of a device as the server copy of the draft of a request, under the device of
 * the open session, whatever the caller sent, or says why it is refused (IHM-42, DSN-32,
 * CL-DSN-17, CL-DSN-22). Rejects when it cannot be served.
 */
export async function saveImportDraft(upload: unknown): Promise<SaveDraftResult> {
  const copy = parsed(UPLOAD, upload);
  const { db, device } = await openedFor(paths.importResult(copy.target.requestId));
  return saveDraft(db, { ...copy, originDevice: device });
}

/**
 * Deletes the server copy of the draft of a request, which the owner discards (IHM-42,
 * DSN-32). Rejects when it cannot be served, and the device then keeps its copy.
 */
export async function discardImportDraft(target: unknown): Promise<void> {
  const draft = parsed(IMPORT_TARGET, target);
  const { db } = await openedFor(paths.importResult(draft.requestId));
  await discardDraft(db, draft);
}

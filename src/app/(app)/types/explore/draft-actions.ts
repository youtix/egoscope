'use server';

import { requireSession } from '@/lib/auth';
import { getDb } from '@/lib/db';
import { checkDeviceDrafts, discardDraft, getDraft, saveDraft } from '@/lib/drafts';
import { paths } from '@/lib/navigation';
import { toEpochMs } from '@/lib/time';

import { DRAFT_TARGET, DRAFT_UPLOAD } from './schema';

import type { Session } from '@/lib/auth';
import type { Database } from '@/lib/db';
import type {
  DraftCheck,
  DraftTarget,
  DraftUpload,
  SaveDraftResult,
  StoredDraft,
} from '@/lib/device-drafts';

/**
 * The session and the database of a draft action, which rejects without them: the device
 * keeps its copy and sends it again at its next contact (IHM-42, IHM-58).
 */
async function draftAccess(): Promise<Readonly<{ session: Session; db: Database }>> {
  const session = await requireSession(paths.exploreTypes());
  const database = session.ok ? await getDb() : null;
  if (!session.ok || database?.ok !== true) {
    throw new Error(
      'The draft action needs an open session and a database: the device keeps its copy.',
    );
  }
  return { session: session.value, db: database.db };
}

/** Answers a device's contact about the drafts it had sent, for an open session (IHM-42, CL-DSN-22). */
export async function checkDrafts(sent: readonly DraftTarget[]): Promise<DraftCheck> {
  const { db } = await draftAccess();
  return checkDeviceDrafts(db, DRAFT_TARGET.array().parse(sent));
}

/** The server copy of a draft, for an open session (IHM-42, CL-DSN-17). */
export async function loadDraft(target: DraftTarget): Promise<StoredDraft | null> {
  const { db } = await draftAccess();
  return getDraft(db, DRAFT_TARGET.parse(target));
}

/** Keeps a device's copy as the server copy of its draft, from this session's device (IHM-42, CL-DSN-17). */
export async function saveDraftCopy(upload: DraftUpload): Promise<SaveDraftResult> {
  const { session, db } = await draftAccess();
  const parsed = DRAFT_UPLOAD.parse(upload);
  return saveDraft(db, {
    ...parsed,
    updatedAt: toEpochMs(parsed.updatedAt),
    originDevice: session.device,
  });
}

/** Deletes the server copy of a draft that the owner discards, for an open session (IHM-42, DSN-32). */
export async function discardDraftCopy(target: DraftTarget): Promise<void> {
  const { db } = await draftAccess();
  await discardDraft(db, DRAFT_TARGET.parse(target));
}

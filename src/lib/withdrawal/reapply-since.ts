// From when the fingerprints count at a restore (CL-TRV-06).
import 'server-only';

import { BACKUP_HOLD_MARGIN_MS } from '@/lib/events';
import { toEpochMs } from '@/lib/time';

import type { ArchiveManifest } from '@/lib/backups';
import type { EpochMs } from '@/lib/time';

/**
 * The instant after which a fingerprint takes part in the re-application of the ledger to
 * the data of `backup`: an older withdrawal is already reflected in the file, where applying
 * it again could only erase another event (TRV-53, CL-TRV-06). A withdrawal still open when
 * the backup read the data can carry an earlier instant than the backup's, hence the margin
 * of CL-DSN-07: the fingerprints kept are exactly those that the purge holds back for a
 * stored backup.
 */
export function reapplicationStart(backup: ArchiveManifest): EpochMs {
  return toEpochMs(backup.exportedAt - BACKUP_HOLD_MARGIN_MS);
}

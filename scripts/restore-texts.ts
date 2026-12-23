/**
 * The texts of the restore command (TRV-53, CL-TRV-06): each refusal in one sentence that says
 * how to put it right, each failed check of the restore's consistency, and the summary with
 * its warnings. Instants are written in ISO 8601, in UTC.
 */
import type {
  ArchiveRefusal,
  FailedCheck,
  RestoreRefusal,
  RestoreSummary,
  SourceRefusal,
} from '@/lib/backups';

/** The code of a connection lost or refused, never its message, which can name the host (TRV-64). */
export function codeOf(error: unknown): string {
  const failure = error instanceof Error && error.cause instanceof Error ? error.cause : error;
  return failure instanceof Error && 'code' in failure ? String(failure.code) : 'unexpected';
}

// Postgres's codes of a table and of a column that a database does not have.
const MISSING_STRUCTURE = new Set(['42P01', '42703']);
// The class of Postgres's codes of a constraint that a row breaks.
const BROKEN_CONSTRAINT = '23';

/**
 * What the command says of a restore that `error` stopped, which its transaction undid whole.
 * The target holds this version's structure, so a table or a column that a restore with a
 * previous database misses is one of the withdrawal ledger there: a second run would stop at
 * the same place (CL-TRV-06). So would one after a row that breaks a constraint, since the
 * archive brings the same rows again: it needs another archive.
 */
export function stopText(error: unknown, hasPrevious: boolean): string {
  const code = codeOf(error);
  if (code.startsWith(BROKEN_CONSTRAINT)) {
    return `✖ restore: the restore stopped (${code}): this version of the application cannot load this archive. Restore another backup or full export. Nothing was restored.`;
  }
  return hasPrevious && MISSING_STRUCTURE.has(code)
    ? `✖ restore: the restore stopped (${code}): the previous database does not hold the withdrawal ledger as this version reads it. Set PREVIOUS_DATABASE_URL_UNPOOLED to the database that the installation leaves, or unset it to restore without its ledger. Nothing was restored.`
    : `✖ restore: the restore stopped (${code}); its transaction keeps all of it or none of it: run the command again.`;
}

/** What the command says when the target has no account and cannot get one. */
function accountText(error: Extract<RestoreRefusal, { kind: 'account' }>['error']): string {
  switch (error.kind) {
    case 'initial-password-missing': {
      return 'The target database has no account: set INITIAL_PASSWORD, from which the restore creates it.';
    }
    case 'initial-password-too-short': {
      return `The target database has no account and INITIAL_PASSWORD is too short to create it: set one of at least ${String(error.minLength)} characters.`;
    }
    case 'invalid-server-env': {
      return `The server environment is invalid: ${error.variables.join(', ')}.`;
    }
  }
}

/** What the command says of an archive that it does not restore. */
function archiveText(refusal: ArchiveRefusal): string {
  switch (refusal.kind) {
    case 'not_an_archive': {
      return 'This file is neither a complete full export nor a complete backup of Egoscope: take the file again, whole.';
    }
    case 'invalid_manifest': {
      return 'The manifest of this archive cannot be read: take an archive that Egoscope made, unchanged.';
    }
    case 'foreign_schema': {
      return 'This archive holds the structure of another version of Egoscope: restore it with that version.';
    }
    case 'changed_file': {
      return `The file ${refusal.table}.jsonl of this archive does not match its manifest: take a copy of the archive that has not changed.`;
    }
  }
}

/** An instant as the command prints it: ISO 8601 in UTC. */
const instant = (at: number) => new Date(at).toISOString();

/** What the command says of a file that it cannot read, or a backup that it cannot decrypt. */
function sourceText(refusal: Exclude<SourceRefusal, ArchiveRefusal>): string {
  switch (refusal.kind) {
    case 'missing_key': {
      return 'This file is a backup, which needs BACKUP_ENCRYPTION_KEY: set it to the key the backup was made with.';
    }
    case 'not_authentic': {
      return 'This backup does not decrypt under BACKUP_ENCRYPTION_KEY: set the key it was made with, or take a copy of the file that has not changed.';
    }
    case 'backup_not_found': {
      return `The backup storage holds no complete backup named ${refusal.name}: give the name of a backup that the storage lists.`;
    }
    case 'storage_failed': {
      if (refusal.error?.kind === 'deferred') {
        const { availableAt } = refusal.error;
        return availableAt === null
          ? "The backup storage's quota leaves no room for the download, whatever the hour: raise its limit in the settings, then run the command again."
          : `The backup storage's quota holds the download back until ${instant(availableAt)}: run the command again then.`;
      }
      const cause = refusal.error === null ? 'cut_short' : refusal.error.kind;
      return `The backup could not be downloaded (${cause}): check the backup storage's configuration and run the command again.`;
    }
  }
}

/** What the command says of a refusal, in one sentence that says how to put it right. */
export function refusalText(refusal: RestoreRefusal | SourceRefusal): string {
  switch (refusal.kind) {
    case 'missing_key':
    case 'not_authentic':
    case 'backup_not_found':
    case 'storage_failed': {
      return sourceText(refusal);
    }
    case 'not_an_archive':
    case 'invalid_manifest':
    case 'foreign_schema':
    case 'changed_file': {
      return archiveText(refusal);
    }
    case 'account': {
      return accountText(refusal.error);
    }
  }
}

/** What the command says of a failed check of the restore's consistency. */
export function checkText(failed: FailedCheck): string {
  switch (failed.check) {
    case 'rows': {
      return `Table ${failed.table}: ${String(failed.loaded)} rows loaded where the manifest gives ${String(failed.expected)}.`;
    }
    case 'foreign_key': {
      return `Table ${failed.table}: ${String(failed.rows)} rows whose ${failed.columns.join(', ')} name no row.`;
    }
    case 'counter': {
      return `The withdrawn-events counter is ${String(failed.counted)}, below the backup's ${String(failed.expected)}.`;
    }
    case 'merged_without_survivor': {
      return `Types withdrawn as merged that name no surviving type: ${failed.types.join(', ')}.`;
    }
  }
}

/** The warnings of CL-TRV-06 that `summary` calls for. */
function warningsOf(summary: RestoreSummary): readonly string[] {
  const backupDate = instant(summary.backupCreatedAt);
  return [
    ...(summary.ledgerCarriedOver
      ? []
      : [
          `The withdrawal ledger could not be carried over: events withdrawn after ${backupDate} may be back and must be withdrawn again.`,
        ]),
    ...(summary.olderThanHorizon
      ? [
          `This file is older than the fingerprint horizon: events withdrawn between ${backupDate} and ${instant(summary.horizonStart)} may be back.`,
        ]
      : []),
    ...(summary.eventsToCheck.length === 0
      ? []
      : [
          `Events to check: several events, or none on the day but some close to it, match a withdrawal: ${summary.eventsToCheck.join(', ')}.`,
        ]),
  ];
}

/** The lines of the restore summary, with the warnings of CL-TRV-06 (TRV-53, CA-TRV-16). */
export function summaryLines(summary: RestoreSummary): readonly string[] {
  const { counts } = summary;
  const backupDate = instant(summary.backupCreatedAt);
  const kind = summary.sourceKind === 'backup' ? 'backup' : 'full export';
  return [
    `Restored the ${kind} of ${backupDate}: ${String(counts.players)} players, ${String(counts.events)} events, ${String(counts.cases)} cases, ${String(counts.researchResults)} research results.`,
    `Players deleted again: ${String(summary.playersDeletedAgain)}. Events withdrawn again: ${String(summary.eventsWithdrawnAgain)}.`,
    `Changes made after ${backupDate} — imports, corrections, dismissals, requalifications, settings — are lost.`,
    ...warningsOf(summary),
    summary.consistencyCheckPassed
      ? 'The consistency check passed.'
      : 'The consistency check failed: the restore is kept.',
  ];
}

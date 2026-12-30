import { lastBackup, storedBackups } from '@/lib/backups';
import { Card, DefinitionList, EmptyState, Notice, StatusPill } from '@/lib/ui';
import { formatCount, formatMegabytes, label, sentence, valueLabel } from '@/lib/wording';

import { PastInstant } from './instants';
import { statusContext } from './queries';

import type { StatusContext } from './queries';
import type { BackupAttempt, BackupRegister } from '@/lib/backups';
import type { DefinitionItem } from '@/lib/ui';
import type { ReactNode } from 'react';

/** The size of a backup that is done, when it is known, or the cause of a failed one (TRV-50). */
function outcomeItems(attempt: BackupAttempt): readonly DefinitionItem[] {
  const { failureCause, sizeBytes } = attempt;
  if (failureCause !== null) {
    return [
      {
        term: sentence('crossCutting.statusBackupFailureCause'),
        details: valueLabel('BackupFailureCause', failureCause),
      },
    ];
  }
  return sizeBytes === null
    ? []
    : [
        {
          term: sentence('crossCutting.statusBackupSize'),
          details: sentence('crossCutting.statusBackupMegabytes', {
            size: formatMegabytes(sizeBytes),
          }),
        },
      ];
}

/** After a failure, the newest backup that is still stored, if any (TRV-50). */
function newestStoredItems(
  attempt: BackupAttempt,
  register: BackupRegister,
  context: StatusContext,
): readonly DefinitionItem[] {
  const [newest] = register.backups;
  return newest === undefined || attempt.status === 'done'
    ? []
    : [
        {
          term: sentence('crossCutting.statusNewestStoredBackup'),
          details: <PastInstant instant={newest.startedAt} moment={context} />,
        },
      ];
}

/** The last attempt and the backups stored, against the number to keep. */
function BackupFacts({
  attempt,
  register,
  context,
}: Readonly<{
  attempt: BackupAttempt;
  register: BackupRegister;
  context: StatusContext;
}>): ReactNode {
  return (
    <DefinitionList
      items={[
        {
          term: sentence('crossCutting.statusLastBackup'),
          details: (
            <div className="flex flex-col items-start gap-1">
              <StatusPill
                label={label('BackupStatus', attempt.status)}
                tone={attempt.status === 'done' ? 'success' : 'danger'}
              />
              <PastInstant instant={attempt.finishedAt ?? attempt.startedAt} moment={context} />
            </div>
          ),
        },
        {
          term: sentence('crossCutting.statusBackupKind'),
          details: valueLabel('BackupKind', attempt.kind),
        },
        ...outcomeItems(attempt),
        ...newestStoredItems(attempt, register, context),
        {
          term: sentence('crossCutting.statusStoredBackups'),
          details: sentence('crossCutting.statusBackupsStored', {
            n: formatCount(register.backups.length),
            kept: formatCount(context.params.get('backups.kept')),
          }),
        },
      ]}
    />
  );
}

/**
 * The backups on the status screen (TRV-46, TRV-50): the last attempt with its instant, its
 * status, its kind and its size, or the cause of its failure and the newest backup still
 * stored; the number stored against the number to keep; and a warning while the register is
 * in doubt (CL-DSN-07). It offers no download of a backup (CL-TRV-04), and shows neither the
 * name of a stored file nor any value of the configuration (TRV-64).
 */
export async function BackupsSection(): Promise<ReactNode> {
  const context = await statusContext();
  const [attempt, register] = await Promise.all([
    lastBackup(context.db),
    storedBackups(context.db),
  ]);
  return (
    <Card title={sentence('crossCutting.statusBackups')}>
      {attempt === null ? (
        <EmptyState
          headingLevel="h3"
          title={sentence('crossCutting.statusNoBackup')}
          reason={sentence('crossCutting.statusNoBackupReason')}
        />
      ) : (
        <BackupFacts attempt={attempt} register={register} context={context} />
      )}
      {register.inDoubt && (
        <Notice tone="warning" message={sentence('crossCutting.statusBackupsInDoubt')} />
      )}
    </Card>
  );
}

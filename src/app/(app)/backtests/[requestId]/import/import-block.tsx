import { io } from 'next/cache';
import { notFound } from 'next/navigation';

import { getDb } from '@/lib/db';
import { getParam } from '@/lib/params';
import { formatZoneStatement, now } from '@/lib/time';
import { Card, DefinitionList, StatusPill, TextLink } from '@/lib/ui';
import { definition, label, sentence } from '@/lib/wording';

import { saveImport } from './actions';
import { checkResult, updatePreview } from './check-actions';
import {
  checkImportDrafts,
  discardImportDraft,
  loadImportDraft,
  saveImportDraft,
} from './draft-actions';
import { importHeader } from './header-queries';
import { ImportComposition } from './import-composition';
import { SavedSummary } from './saved-summary';
import { acceptImportSupplement } from './summary-actions';
import { importSummary } from './summary-queries';

import type { ImportHeader } from './header-queries';
import type { ImportAddress } from './import-address';
import type { ShownPreview } from './queries';
import type { ImportActions } from './use-import-flow';
import type { Database } from '@/lib/db';
import type { DraftServer } from '@/lib/device-drafts';
import type { ReactNode } from 'react';

const ACTIONS: ImportActions<ShownPreview> = {
  check: checkResult,
  update: updatePreview,
  save: saveImport,
};
const DRAFT_SERVER: DraftServer = {
  check: checkImportDrafts,
  load: loadImportDraft,
  save: saveImportDraft,
  discard: discardImportDraft,
};

/** The database, without which the screen has nothing to show. */
async function screenDatabase(): Promise<Database> {
  const database = await getDb();
  if (!database.ok) {
    throw new Error(`The import page cannot reach the database: ${database.error.kind}.`);
  }
  return database.db;
}

/** The statement at the top of the import page of the zone its times are written in, "Times in Paris time" (CL-IHM-04). */
export async function importZoneStatement(): Promise<string> {
  return formatZoneStatement(await getParam(await screenDatabase(), 'display.timeZone'));
}

/** Whose result is awaited, for which request, and the status of that request (IHM-28, IHM-17). */
function RequestHead({ player, reference, path, status }: ImportHeader): ReactNode {
  return (
    <Card>
      <DefinitionList
        items={[
          {
            term: definition('followedPlayer').label,
            details: <TextLink href={player.path} label={player.displayName} />,
          },
          {
            term: sentence('backtests.requestReference'),
            details: <TextLink href={path} label={reference} />,
          },
          {
            term: sentence('backtests.requestStatus'),
            details: <StatusPill label={label('BacktestRequestStatus', status)} />,
          },
        ]}
      />
    </Card>
  );
}

/**
 * What the import page reads (IHM-28, IHM-30, IMP-01, IMP-08): the request with its player,
 * whatever its state, then the screen that carries a result from its paste to its save,
 * under the summary of the saved import that the address names. A request or an import that
 * does not exist, and an import of another request, are a missing page (CL-IHM-19).
 */
export async function ImportBlock({
  address: { requestId, importId },
}: Readonly<{ address: ImportAddress }>): Promise<ReactNode> {
  // The day of the summary is that of the request.
  await io();
  const db = await screenDatabase();
  const at = now();
  const header = await importHeader(db, requestId, at);
  if (header === null) {
    notFound();
  }
  const { maxMegabytes, timeZone } = header;
  const summary =
    importId === null ? null : await importSummary(db, { requestId, importId }, { at, timeZone });
  if (importId !== null && summary === null) {
    notFound();
  }
  return (
    <div className="flex flex-col gap-6">
      <RequestHead {...header} />
      <ImportComposition
        requestId={requestId}
        maxMegabytes={maxMegabytes}
        timeZone={timeZone}
        draftServer={DRAFT_SERVER}
        actions={ACTIONS}
        savedImportId={importId}
        summary={
          summary === null ? null : (
            <SavedSummary
              requestId={requestId}
              summary={summary}
              timeZone={timeZone}
              acceptAction={acceptImportSupplement}
            />
          )
        }
      />
    </div>
  );
}

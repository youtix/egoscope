import { render, screen, within } from '@testing-library/react';
import { isValidElement } from 'react';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { createTestDatabase } from '@/lib/db';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertEventType,
  insertImport,
  insertPlayer,
  insertRequest,
  setOwnerParam,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { saveImport } from './actions';
import { checkResult, updatePreview } from './check-actions';
import {
  checkImportDrafts,
  discardImportDraft,
  loadImportDraft,
  saveImportDraft,
} from './draft-actions';
import { ImportBlock, importZoneStatement } from './import-block';
import { ImportComposition } from './import-composition';
import { SavedSummary } from './saved-summary';
import { acceptImportSupplement } from './summary-actions';
import { importSummary } from './summary-queries';

import type { ImportAddress } from './import-address';
import type { ImportSummary } from './summary-queries';
import type { Database, DatabaseResult } from '@/lib/db';
import type { RequestRow } from '@/lib/testing';
import type { ReactElement, ReactNode } from 'react';

const harness = vi.hoisted(() => ({ getDb: vi.fn<() => Promise<DatabaseResult>>() }));
vi.mock(import('@/lib/db'), async (importOriginal) => ({
  ...(await importOriginal()),
  getDb: harness.getDb,
}));
// The screen in the browser proves itself in import-composition.test.tsx: here it only
// receives its props.
vi.mock(import('./import-composition'), () => ({ ImportComposition: () => null }));

const AT = toEpochMs(Date.UTC(2026, 10, 23, 9));
const EARLIER = new Date(Date.UTC(2026, 10, 20, 9));
const PLAYER_ID = '0f6c2a4e-8b1d-4c3f-9a7e-5d2b1c0e9f77';
const ZONE = 'America/New_York';
const NOT_FOUND = { digest: 'NEXT_HTTP_ERROR_FALLBACK;404' };

/** The props of every element of the component `type` among `node` and its descendants. */
function propsOf(node: ReactNode, type: ReactElement['type']): readonly unknown[] {
  if (Array.isArray(node)) {
    return node.flatMap((child: ReactNode) => propsOf(child, type));
  }
  if (!isValidElement<Readonly<{ children?: ReactNode }>>(node)) {
    return [];
  }
  return node.type === type ? [node.props] : propsOf(node.props.children, type);
}

/** The details of the term `term` of the head. */
function detailsOf(term: string): HTMLElement {
  const index = screen.getAllByRole('term').findIndex(({ textContent }) => textContent === term);
  const details = screen.getAllByRole('definition')[index];
  if (details === undefined) {
    throw new Error(`The head has no term ${term}.`);
  }
  return details;
}

const blockOf = async (address: ImportAddress) => ImportBlock({ address });

/** What the screen in the browser gets for the request, whatever its address names. */
const screenProps = (requestId: number) => ({
  requestId,
  maxMegabytes: 3,
  timeZone: ZONE,
  draftServer: {
    check: checkImportDrafts,
    load: loadImportDraft,
    save: saveImportDraft,
    discard: discardImportDraft,
  },
  actions: { check: checkResult, update: updatePreview, save: saveImport },
});

/** The summary of an import that exists, as the block reads it. */
async function savedSummary(
  db: Database,
  address: Readonly<{ requestId: number; importId: number }>,
): Promise<ImportSummary> {
  const summary = await importSummary(db, address, { at: AT, timeZone: ZONE });
  if (summary === null) {
    throw new Error('The import of the test has no summary.');
  }
  return summary;
}

describe('ImportBlock', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;

  beforeEach(async () => {
    onTestFinished(installFakeClock(fixedClock(AT)));
    const database = await createTestDatabase();
    onTestFinished(database.close);
    ({ db } = database);
    harness.getDb.mockResolvedValue({ ok: true, db });
    await insertEventType(db);
    await insertPlayer(db, { overrides: { id: PLAYER_ID, displayName: 'Teodric Vannoy' } });
    await setOwnerParam(db, 'imports.maxPastedTextMegabytes', 3);
    await setOwnerParam(db, 'display.timeZone', ZONE);
  }, DATABASE_TEST_TIMEOUT_MS);

  const requestOf = async (overrides = {}): Promise<RequestRow> =>
    insertRequest(db, { playerId: PLAYER_ID, overrides });

  /** An import of a request already imported, and that request. */
  async function imported(): Promise<Readonly<{ requestId: number; importId: number }>> {
    const request = await requestOf({ status: 'imported', importedAt: EARLIER });
    const { id } = await insertImport(db, { request, covered: [], importedAt: EARLIER });
    return { requestId: request.id, importId: id };
  }

  it.each([
    ['To do', { status: 'to_do' }],
    ['Imported', { status: 'imported', importedAt: EARLIER }],
    ['Canceled', { status: 'canceled', canceledAt: EARLIER }],
  ] as const)(
    '[IHM-28] [IHM-17] [IMP-01] [IMP-08] opens a request in the state %s with its player, its reference and its status',
    async (status, overrides) => {
      const { id, reference } = await requestOf(overrides);

      render(await blockOf({ requestId: id, importId: null }));

      const player = within(detailsOf('Player')).getByRole('link', { name: 'Teodric Vannoy' });
      expect(player).toHaveAttribute('href', `/players/${PLAYER_ID}`);
      const request = within(detailsOf('Reference')).getByRole('link', { name: reference });
      expect(request).toHaveAttribute('href', `/backtests/${String(id)}`);
      expect(detailsOf('Status')).toHaveTextContent(new RegExp(`^${status}$`, 'u'));
      expect(screen.queryAllByRole('button')).toStrictEqual([]);
    },
  );

  it('[IHM-28] gives the screen its settings and its actions, and no summary without an import', async () => {
    const { id } = await requestOf();

    const block = await blockOf({ requestId: id, importId: null });

    expect(propsOf(block, ImportComposition)).toStrictEqual([
      { ...screenProps(id), savedImportId: null, summary: null },
    ]);
  });

  it('[IHM-30] [IMP-35] gives the screen the summary of the import that the address names', async () => {
    const { requestId, importId } = await imported();
    const summary = await savedSummary(db, { requestId, importId });

    const block = await blockOf({ requestId, importId });

    expect(summary).toMatchObject({ importId, player: { displayName: 'Teodric Vannoy' } });
    expect(propsOf(block, ImportComposition)).toStrictEqual([
      {
        ...screenProps(requestId),
        savedImportId: importId,
        summary: (
          <SavedSummary
            requestId={requestId}
            summary={summary}
            timeZone={ZONE}
            acceptAction={acceptImportSupplement}
          />
        ),
      },
    ]);
  });

  it('[CL-IHM-19] is a missing page for an unknown request, an unknown import and an import of another request', async () => {
    const { requestId, importId } = await imported();
    const other = await requestOf();

    await expect(blockOf({ requestId: other.id + 1, importId: null })).rejects.toMatchObject(
      NOT_FOUND,
    );
    await expect(blockOf({ requestId, importId: importId + 1 })).rejects.toMatchObject(NOT_FOUND);
    await expect(blockOf({ requestId: other.id, importId })).rejects.toMatchObject(NOT_FOUND);
  });

  it('[CL-IHM-04] states the zone of the owner', async () => {
    await expect(importZoneStatement()).resolves.toBe('Times in New York time');
  });

  it('fails without a database, which the error screen says', async () => {
    harness.getDb.mockResolvedValue({ ok: false, error: { kind: 'database-not-configured' } });

    const failure = 'The import page cannot reach the database: database-not-configured.';
    await expect(blockOf({ requestId: 1, importId: null })).rejects.toThrow(failure);
    await expect(importZoneStatement()).rejects.toThrow(failure);
  });
});

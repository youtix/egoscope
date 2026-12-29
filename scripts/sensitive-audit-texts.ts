/**
 * The audit of the free texts that the application stores (DSN-10), run by the unit suite
 * alone: the list of the texts under the wording rules, held to the columns that the data
 * model classes as free texts, and the writers that the owner's gestures reach, which the
 * tests drive with texts that break the rules. The texts of the Lot 2 files have an audit of
 * their own.
 */
import { cancel } from '@/lib/backtests';
import { createHistorical } from '@/lib/events';
import { correctHistorical, deleteHistorical } from '@/lib/imports';
import { excludeCase } from '@/lib/sensitivity';
import { modify, reject, withdrawType } from '@/lib/taxonomy';
import { insertEventSource, insertEventType, profiledPlayer, requestToDo } from '@/lib/testing';
import { toIsoDate } from '@/lib/time';

import type { DataModel } from './sensitive-audit';
import type { Database, Transaction } from '@/lib/db';
import type { HistoricalCorrection } from '@/lib/imports';
import type { Result } from '@/lib/result';
import type { CaseRow, EventRow, EventTypeRow, RequestRow } from '@/lib/testing';

/** The rows that the writers change: one of each kind that takes a free text. */
type Rows = Readonly<{
  event: EventRow;
  importId: number;
  measured: CaseRow;
  validated: EventTypeRow;
  proposed: EventTypeRow;
  request: RequestRow;
}>;

/** An operation that stores a free text the owner or the research AI wrote, and its columns. */
export type Writer = Readonly<{
  name: string;
  columns: readonly string[];
  write: (tx: Transaction, rows: Rows, text: string) => Promise<Result<unknown, unknown>>;
}>;

const TEXT_CLASS = 'TX';
const VALID_TEXT = 'The press covers the player for two days.';
const SOURCE_URL = 'https://news.example.com/2024/11/21/storm';

/** Saves an event of the import with one of its texts replaced. */
async function create(
  tx: Transaction,
  { event, importId }: Rows,
  texts: Readonly<{ description?: string; unverifiedNote?: string }>,
): Promise<Result<unknown, unknown>> {
  const unknown = { value: 'unknown', origin: null } as const;
  return createHistorical(tx, {
    importId,
    events: [
      {
        playerId: event.playerId,
        eventTypeId: event.eventTypeId,
        sheetEventTypeId: event.eventTypeId,
        sheetVersionNumber: 1,
        referenceDate: { on: toIsoDate('2024-11-21'), at: null },
        description: VALID_TEXT,
        context: { injuryReturn: unknown, gameStakes: unknown },
        researchConfidence: 'high',
        unverifiedNote: null,
        precedence: 'to_verify',
        sources: [
          {
            url: SOURCE_URL,
            cleanedUrl: SOURCE_URL,
            outlet: 'Courtside Daily',
            title: 'A day of wide coverage',
            publicationDate: { on: toIsoDate('2024-11-21'), at: null },
          },
        ],
        warnings: [],
        ...texts,
      },
    ],
  });
}

const correct = async (
  tx: Transaction,
  { event }: Rows,
  texts: Pick<HistoricalCorrection, 'description' | 'unverifiedNote'>,
) => correctHistorical(tx, event.id, { ...texts, expectedVersion: event.rowVersion });

/** Modifies the sheet of the validated type, unchanged, as a change that creates a version. */
async function modifySheet(
  tx: Transaction,
  { validated }: Rows,
  reason: string,
): Promise<Result<unknown, unknown>> {
  return modify(tx, validated.id, {
    sheet: {
      name: validated.name,
      definition: validated.definition ?? '',
      inclusionCriteria: validated.inclusionCriteria ?? '',
      exclusionCriteria: validated.exclusionCriteria ?? '',
      datingRule: validated.datingRule ?? '',
      genericExample: validated.genericExample ?? '',
      documentationDifficulty: validated.documentationDifficulty ?? 'medium',
    },
    qualification: { kind: 'substantive', scope: 'broadens' },
    reason,
    expectedVersion: validated.rowVersion,
  });
}

/** Every writer of a free text of the core tables, each given a text to store (DSN-10). */
export const WRITERS: readonly Writer[] = [
  {
    name: 'createHistorical, the description',
    columns: ['events.description'],
    write: async (tx, rows, description) => create(tx, rows, { description }),
  },
  {
    name: 'createHistorical, the unverified note',
    columns: ['events.unverified_note'],
    write: async (tx, rows, unverifiedNote) => create(tx, rows, { unverifiedNote }),
  },
  {
    name: 'correctHistorical, the description',
    columns: ['events.description'],
    write: async (tx, rows, description) => correct(tx, rows, { description }),
  },
  {
    name: 'correctHistorical, the unverified note',
    columns: ['events.unverified_note'],
    write: async (tx, rows, unverifiedNote) => correct(tx, rows, { unverifiedNote }),
  },
  {
    name: 'deleteHistorical',
    columns: ['tally_exits.deletion_detail'],
    write: async (tx, { event }, detail) =>
      deleteHistorical(tx, event.id, {
        reason: 'other',
        detail,
        expectedVersion: event.rowVersion,
      }),
  },
  {
    name: 'excludeCase',
    columns: ['case_manual_decisions.comment'],
    write: async (tx, { measured }, comment) =>
      excludeCase(tx, measured.id, {
        reason: 'other_confounding_factor',
        comment,
        expectedVersion: measured.rowVersion,
      }),
  },
  {
    name: 'withdrawType',
    columns: ['event_types.withdrawal_reason'],
    write: async (tx, { validated }, reason) =>
      withdrawType(tx, validated.id, { reason, expectedVersion: validated.rowVersion }),
  },
  {
    name: 'reject',
    columns: ['event_types.rejection_comment'],
    write: async (tx, { proposed }, comment) =>
      reject(tx, proposed.id, {
        reason: 'other',
        comment,
        expectedVersion: proposed.rowVersion,
      }),
  },
  {
    name: 'cancel',
    columns: ['backtest_requests.cancellation_reason_text'],
    write: async (tx, { request }, reason) =>
      cancel(tx, { requestId: request.id, reason, expectedVersion: request.rowVersion }),
  },
  {
    name: 'modify',
    columns: ['type_sheet_versions.reason', 'type_sheet_changes.reason'],
    write: modifySheet,
  },
];

const SHEET_TEXT = 'a text of a type sheet, which CL-DSN-03 leaves out of the check';
const LOT_2 = 'a text of Lot 2, proven under DSN-25 and by the detected events';

/** The free texts that no writer above stores, each with the reason. */
export const NOT_DRIVEN: ReadonlyMap<string, string> = new Map([
  ['event_types.name', SHEET_TEXT],
  ['event_types.definition', SHEET_TEXT],
  ['event_types.inclusion_criteria', SHEET_TEXT],
  ['event_types.exclusion_criteria', SHEET_TEXT],
  ['event_types.dating_rule', SHEET_TEXT],
  ['event_types.generic_example', SHEET_TEXT],
  ['event_types.caution_notes', SHEET_TEXT],
  ['type_sheet_versions.content', SHEET_TEXT],
  ['type_sheet_changes.content_before', SHEET_TEXT],
  ['type_sheet_changes.content_after', SHEET_TEXT],
  ['events.dismissal_comment', LOT_2],
  ['event_status_changes.dismissal_comment', LOT_2],
  ['event_types.no_fit_reason', LOT_2],
  ['type_occurrences.justification', LOT_2],
  ['imports.declared_limitations', 'judged by the check of a result, before any save'],
]);

/** The texts of the list: those of the writers, then those that none stores. */
const LISTED: readonly string[] = [
  ...new Set([...WRITERS.flatMap(({ columns }) => columns), ...NOT_DRIVEN.keys()]),
];

/**
 * Compares the list of the free texts with the columns that the data model classes as such,
 * both ways, so that a later text joins the list with its writer or its reason (DSN-10).
 */
export function auditTexts(
  { columns }: DataModel,
  listed: readonly string[] = LISTED,
): readonly string[] {
  const classed = columns
    .filter(({ classes }) => classes.includes(TEXT_CLASS))
    .map(({ table, column }) => `${table}.${column}`);
  return [
    ...classed
      .filter((name) => !listed.includes(name))
      .map((name) => `${name}: a free text without a writer or a reason`),
    ...listed
      .filter((name) => !classed.includes(name))
      .map((name) => `${name}: no free text of the data model`),
  ];
}

/** The rows that the writers change, in `db`: a profiled player's, a proposal and a request to do. */
export async function writtenRows(db: Database): Promise<Rows> {
  const { imported, events, cases } = await profiledPlayer(db);
  const [event] = events;
  const [measured] = cases;
  if (event === undefined || measured === undefined) {
    throw new Error('The profiled player has no event or no measured case.');
  }
  await insertEventSource(db, { playerEventId: event.id });
  const { request } = await requestToDo(db);
  return {
    event,
    importId: imported.id,
    measured,
    validated: await insertEventType(db),
    proposed: await insertEventType(db, {
      id: 'public-feud',
      name: 'Public feud',
      status: 'proposed',
    }),
    request,
  };
}

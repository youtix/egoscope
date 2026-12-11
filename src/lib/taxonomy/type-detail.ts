// What the page of one type and the to-do list read about it: the type with its links and
// dated transitions, its versions with their counts, its history, and the events still
// to review. Apart from queries.ts only to keep each file within the size limits.
import 'server-only';

import { and, asc, count, eq, inArray, isNotNull } from 'drizzle-orm';
import { z } from 'zod';

import {
  events,
  eventTypes,
  eventTypeStatusChanges,
  followedPlayers,
  typeIllustrationSources,
  typeOccurrences,
  typeSheetChanges,
  typeSheetVersions,
} from '@/lib/db';
import { toIsoDate } from '@/lib/time';

import { allTypes, instant, SHEET_CONTENT, sheetContent, typeRef } from './queries';

import type { EventTypeStatus, Reader, SheetContent, TypeRef } from './queries';
import type {
  EventTypeRow,
  TypeIllustrationSourceRow,
  TypeSheetChangeRow,
  TypeSheetVersionRow,
} from './types';
import type { DateOrInstant } from '@/lib/events';
import type { EpochMs, IsoDate } from '@/lib/time';

/** A dated transition of a type: `{ at, from, to }`, `from` null for a split-born type (TAX-10). */
export type StatusTransition = Readonly<{
  at: EpochMs;
  from: EventTypeStatus | null;
  to: EventTypeStatus;
}>;

/**
 * Everything the page of a type shows of it: `id`, `status`, `origin`, `createdAt`,
 * `sheet` (its current `SheetContent`), `currentVersionNumber`, `calendarDerivation`,
 * `switchedOffCriterion`, the reasons (`rejectionReason`, `rejectionComment`,
 * `withdrawalReasonKind`, `withdrawalReason`), the links (`mergedInto`, the types it
 * absorbed in `mergedFrom`, `splitFrom`, `splitInto`), `noFitReason`, its dated
 * `transitions` in order, its `occurrenceCount`, the `illustrationSources` of a proposal and
 * its `rowVersion`, which a save compares (CL-IHM-18).
 */
export type TypeDetail = Readonly<
  Pick<
    EventTypeRow,
    | 'id'
    | 'status'
    | 'origin'
    | 'currentVersionNumber'
    | 'calendarDerivation'
    | 'switchedOffCriterion'
    | 'rejectionReason'
    | 'rejectionComment'
    | 'withdrawalReasonKind'
    | 'withdrawalReason'
    | 'noFitReason'
    | 'rowVersion'
  > & {
    createdAt: EpochMs;
    sheet: SheetContent;
    mergedInto: TypeRef | null;
    mergedFrom: readonly TypeRef[];
    splitFrom: TypeRef | null;
    splitInto: readonly TypeRef[];
    transitions: readonly StatusTransition[];
    occurrenceCount: number;
    illustrationSources: readonly IllustrationSource[];
  }
>;

/**
 * A real article that an exploration cited for a proposal: its link, its outlet and title
 * when it had them, and its publication date as written, with its instant and offset when
 * it had a time (TAX-03, CL-TAX-16).
 */
export type IllustrationSource = Readonly<{
  url: string;
  outlet: string | null;
  title: string | null;
  publicationDate: DateOrInstant;
}>;

async function transitionsOf(db: Reader, typeId: string): Promise<readonly StatusTransition[]> {
  const rows = await db
    .select({
      at: eventTypeStatusChanges.changedAt,
      from: eventTypeStatusChanges.fromStatus,
      to: eventTypeStatusChanges.toStatus,
    })
    .from(eventTypeStatusChanges)
    .where(eq(eventTypeStatusChanges.eventTypeId, typeId))
    .orderBy(asc(eventTypeStatusChanges.changedAt), asc(eventTypeStatusChanges.id));
  return rows.map((row) => ({ ...row, at: instant(row.at) }));
}

/** The occurrences recorded for `typeId`, the originating fact excepted (TAX-18). */
async function occurrenceCountOf(db: Reader, typeId: string): Promise<number> {
  const [row] = await db
    .select({ occurrences: count() })
    .from(typeOccurrences)
    .where(
      and(eq(typeOccurrences.eventTypeId, typeId), eq(typeOccurrences.isOriginatingFact, false)),
    );
  return row?.occurrences ?? 0;
}

/**
 * The publication date of `row` as written, and its instant and offset when it had a time
 * (CL-IMP-09).
 */
function publicationDateOf(row: TypeIllustrationSourceRow): DateOrInstant {
  const { publicationAt: at, publicationOffsetMinutes: offsetMinutes } = row;
  const on = toIsoDate(row.publicationDateOn);
  if (at === null) {
    return { on, at: null };
  }
  if (offsetMinutes === null) {
    throw new Error(`The illustration source ${String(row.id)} has a time and no offset.`);
  }
  return { on, at: instant(at), offsetMinutes };
}

/**
 * The articles cited for the proposal `type`, in their stored order; none for any other
 * status, which CL-TAX-16 erases them at validation and rejection (TAX-03).
 */
async function illustrationSourcesOf(
  db: Reader,
  type: EventTypeRow,
): Promise<readonly IllustrationSource[]> {
  if (type.status !== 'proposed') {
    return [];
  }
  const rows = await db
    .select()
    .from(typeIllustrationSources)
    .where(eq(typeIllustrationSources.eventTypeId, type.id))
    .orderBy(asc(typeIllustrationSources.position), asc(typeIllustrationSources.id));
  return rows.map((row) => ({
    url: row.url,
    outlet: row.outlet,
    title: row.title,
    publicationDate: publicationDateOf(row),
  }));
}

/** The links of `type` to the other types, by reference (TAX-27, TAX-29). */
function linksOf(type: EventTypeRow, types: readonly EventTypeRow[]) {
  const refs = (isLinked: (candidate: EventTypeRow) => boolean) =>
    types.filter((candidate) => isLinked(candidate)).map((candidate) => typeRef(candidate));
  return {
    mergedInto: refs((candidate) => candidate.id === type.mergedIntoTypeId)[0] ?? null,
    mergedFrom: refs((candidate) => candidate.mergedIntoTypeId === type.id),
    splitFrom: refs((candidate) => candidate.id === type.splitFromTypeId)[0] ?? null,
    splitInto: refs((candidate) => candidate.splitFromTypeId === type.id),
  };
}

/**
 * The type of `typeId` as its page shows it (TAX-03, TAX-10, TAX-13, TAX-18, TAX-27, TAX-29,
 * TAX-31, CL-TAX-16, CL-TAX-17, CL-TAX-20), with its occurrence count: the occurrences
 * recorded for it, the one that originated it not counted, and 0 when it has none (TAX-18),
 * and, for a proposal, the articles that an exploration cited for it, in their stored order
 * (TAX-03). Null when no type has that identifier.
 */
export async function getType(db: Reader, typeId: string): Promise<TypeDetail | null> {
  const types = await allTypes(db);
  const type = types.find((candidate) => candidate.id === typeId);
  if (type === undefined) {
    return null;
  }
  return {
    id: type.id,
    status: type.status,
    origin: type.origin,
    createdAt: instant(type.createdAt),
    sheet: sheetContent(type),
    currentVersionNumber: type.currentVersionNumber,
    calendarDerivation: type.calendarDerivation,
    switchedOffCriterion: type.switchedOffCriterion,
    rejectionReason: type.rejectionReason,
    rejectionComment: type.rejectionComment,
    withdrawalReasonKind: type.withdrawalReasonKind,
    withdrawalReason: type.withdrawalReason,
    noFitReason: type.noFitReason,
    rowVersion: type.rowVersion,
    ...linksOf(type, types),
    transitions: await transitionsOf(db, typeId),
    occurrenceCount: await occurrenceCountOf(db, typeId),
    illustrationSources: await illustrationSourcesOf(db, type),
  };
}

/**
 * A version of a sheet with what it did to events (TAX-20, TAX-26): `versionNumber`,
 * `createdAt`, `kind`, `substantiveScope`, `mergeCoversUnion`, `isBroadening`, `reason`
 * and the four counts `requalifiedConformingCount`, `reassignedCount`, `erasedCount` and
 * `supplementaryRequestsProposedCount`.
 */
export type VersionCounters = Readonly<
  Omit<TypeSheetVersionRow, 'id' | 'eventTypeId' | 'content' | 'createdAt'> & {
    createdAt: EpochMs;
  }
>;

/**
 * The versions of the sheet of `typeId`, first to last, each with its date, kind, scope,
 * reason and the four counts that stay visible whatever later edits do (TAX-20, TAX-22,
 * TAX-26, CL-TAX-06).
 */
export async function versionCounters(
  db: Reader,
  typeId: string,
): Promise<readonly VersionCounters[]> {
  const rows = await db
    .select({
      versionNumber: typeSheetVersions.versionNumber,
      createdAt: typeSheetVersions.createdAt,
      kind: typeSheetVersions.kind,
      substantiveScope: typeSheetVersions.substantiveScope,
      mergeCoversUnion: typeSheetVersions.mergeCoversUnion,
      isBroadening: typeSheetVersions.isBroadening,
      reason: typeSheetVersions.reason,
      requalifiedConformingCount: typeSheetVersions.requalifiedConformingCount,
      reassignedCount: typeSheetVersions.reassignedCount,
      erasedCount: typeSheetVersions.erasedCount,
      supplementaryRequestsProposedCount: typeSheetVersions.supplementaryRequestsProposedCount,
    })
    .from(typeSheetVersions)
    .where(eq(typeSheetVersions.eventTypeId, typeId))
    .orderBy(asc(typeSheetVersions.versionNumber));
  return rows.map((row) => ({ ...row, createdAt: instant(row.createdAt) }));
}

/**
 * The numbers of the broadening versions of the listed types, in ascending order, read in
 * one query: the versions that TAX-24 applies to, a merge's or a split's included, from
 * which the backtest coverage tells which periods still count (CL-BKT-05 rule 1,
 * CL-BKT-06). A listed type without a broadening version has no entry.
 */
export async function broadeningVersions(
  db: Reader,
  typeIds: readonly string[],
): Promise<ReadonlyMap<string, readonly number[]>> {
  const rows = await db
    .select({
      eventTypeId: typeSheetVersions.eventTypeId,
      versionNumber: typeSheetVersions.versionNumber,
    })
    .from(typeSheetVersions)
    .where(
      and(
        inArray(typeSheetVersions.eventTypeId, [...typeIds]),
        eq(typeSheetVersions.isBroadening, true),
      ),
    )
    .orderBy(asc(typeSheetVersions.versionNumber));
  const versions = new Map<string, number[]>();
  for (const { eventTypeId, versionNumber } of rows) {
    versions.set(eventTypeId, [...(versions.get(eventTypeId) ?? []), versionNumber]);
  }
  return versions;
}

// A history entry's content: the sheet's, plus the switched-off criterion (TAX-21, CL-TAX-17).
const SHEET_CHANGE_CONTENT = SHEET_CONTENT.extend({
  switchedOffCriterion: z.enum(eventTypes.switchedOffCriterion.enumValues).nullable(),
});

/** A history entry's content: `SheetContent` plus `switchedOffCriterion` (TAX-21, CL-TAX-17). */
export type SheetChangeContent = Readonly<z.infer<typeof SHEET_CHANGE_CONTENT>>;

/**
 * An entry of a sheet's history (TAX-21): `id`, the identity of its `type_sheet_changes`
 * row, which no other entry shares, `changedAt`, `changeKind`, `substantiveScope`,
 * `reason`, `before` and `after` (each a `SheetChangeContent`) and the
 * `resultingVersionNumber` of a substantive change.
 */
export type SheetHistoryEntry = Readonly<
  Pick<
    TypeSheetChangeRow,
    'id' | 'changeKind' | 'substantiveScope' | 'reason' | 'resultingVersionNumber'
  > & {
    changedAt: EpochMs;
    before: SheetChangeContent;
    after: SheetChangeContent;
  }
>;

/**
 * The history of the sheet of `typeId`, oldest first: every saved change, formal or
 * substantive, and every change of the criterion switch, with its date, qualification,
 * reason and the content before and after (TAX-21, CL-TAX-06, CL-TAX-17).
 */
export async function sheetHistory(
  db: Reader,
  typeId: string,
): Promise<readonly SheetHistoryEntry[]> {
  const rows = await db
    .select()
    .from(typeSheetChanges)
    .where(eq(typeSheetChanges.eventTypeId, typeId))
    .orderBy(asc(typeSheetChanges.changedAt), asc(typeSheetChanges.id));
  return rows.map((row) => ({
    id: row.id,
    changedAt: instant(row.changedAt),
    changeKind: row.changeKind,
    substantiveScope: row.substantiveScope,
    reason: row.reason,
    before: SHEET_CHANGE_CONTENT.parse(row.contentBefore),
    after: SHEET_CHANGE_CONTENT.parse(row.contentAfter),
    resultingVersionNumber: row.resultingVersionNumber,
  }));
}

const TYPE_LINK_MARK = z.enum(events.typeLinkMark.enumValues);

/** The mark of an event to review: `'to_requalify' | 'to_distribute'` (TAX-25, TAX-29). */
export type TypeLinkMark = z.infer<typeof TYPE_LINK_MARK>;

/**
 * An event to review (TAX-25, TAX-29): `eventId`, `mark`, `typeId`, `player` (`id` and
 * `displayName`), its reference date (`referenceDateOn` as written, or `referenceAt`, an
 * instant, whichever it has), its `description`, its `rowVersion`, which the review sends
 * as the `expectedVersion` of its save (CL-IHM-18), and `version`, the sheet it is
 * qualified under (`typeId`, `versionNumber`), which may be another type's (CL-TAX-08).
 */
export type EventToReview = Readonly<{
  eventId: number;
  mark: TypeLinkMark;
  typeId: string;
  player: Readonly<{ id: string; displayName: string }>;
  referenceDateOn: IsoDate | null;
  referenceAt: EpochMs | null;
  description: string;
  rowVersion: number;
  version: Readonly<{ typeId: string; versionNumber: number }>;
}>;

/**
 * The events marked to requalify or to distribute, of `typeId` or of every type, by type
 * then in the order they were recorded (TAX-25, TAX-29): the to-do list's items.
 */
export async function eventsToReview(
  db: Reader,
  typeId?: string,
): Promise<readonly EventToReview[]> {
  const rows = await db
    .select({
      eventId: events.id,
      mark: events.typeLinkMark,
      typeId: events.eventTypeId,
      player: { id: followedPlayers.id, displayName: followedPlayers.displayName },
      referenceDateOn: events.referenceDateOn,
      referenceAt: events.referenceAt,
      description: events.description,
      rowVersion: events.rowVersion,
      version: { typeId: events.sheetEventTypeId, versionNumber: events.sheetVersionNumber },
    })
    .from(events)
    .innerJoin(followedPlayers, eq(followedPlayers.id, events.playerId))
    .where(
      and(
        isNotNull(events.typeLinkMark),
        typeId === undefined ? undefined : eq(events.eventTypeId, typeId),
      ),
    )
    .orderBy(asc(events.eventTypeId), asc(events.id));
  return rows.map(({ mark, referenceDateOn: on, referenceAt: at, ...row }) => ({
    ...row,
    mark: TYPE_LINK_MARK.parse(mark),
    referenceDateOn: on === null ? null : toIsoDate(on),
    referenceAt: at === null ? null : instant(at),
  }));
}

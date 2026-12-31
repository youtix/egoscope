// The detected events as their list and their sheet show them (IHM-32, IHM-67): newest
// first with their filters, their confidence or user origin, their marks, the late-detection
// mark derived from the measured or expected game (DET-33, CL-DET-16), the position of a
// dismissal (CL-DET-15), the sheet and requests each triggered and its case's status; and
// one event's attached articles with the result that attached each (DET-53).
import 'server-only';

import { and, asc, desc, eq, exists, inArray, sql } from 'drizzle-orm';

import { sheetOfEvent } from '@/lib/alerts';
import {
  articleAttachments,
  articles,
  backtestRequestEvents,
  backtestRequests,
  classificationFacts,
  classificationResults,
  eventMarks,
  events,
  eventTypes,
  followedPlayers,
} from '@/lib/db';
import { expectedGame } from '@/lib/games';
import { caseOfEvent } from '@/lib/sensitivity';
import { isDetectedAfterTipOff, isPostTipOff } from '@/lib/stats-engine';
import { toEpochMs } from '@/lib/time';

import { provenanceColumns, provenanceOf } from './article-fate';
import { pageOf, pageWindow } from './queries';

import type { ResultProvenance } from './article-fate';
import type { DetectionListPage, Reader } from './queries';
import type { SheetOfEvent } from '@/lib/alerts';
import type {
  ClassificationOrigin,
  DetectedState,
  DismissalReason,
  EventRow,
  StoredEventMark,
} from '@/lib/events';
import type { CaseStatus } from '@/lib/sensitivity';
import type { TipOffGames } from '@/lib/stats-engine';
import type { EpochMs } from '@/lib/time';
import type { SQL } from 'drizzle-orm';

const instant = (date: Date): EpochMs => toEpochMs(date.getTime());

/** A mark of a detected event: a stored one still set, or the derived late-detection mark. */
export type DetectedEventMarkName = StoredEventMark | 'detected_after_tip_off';

/** What the detected-events list is filtered by (IHM-32, CL-DET-10): each filter is optional. */
export type DetectedEventsFilter = Readonly<{
  status?: DetectedState['detectedStatus'];
  playerId?: string;
  eventTypeId?: string;
  mark?: StoredEventMark;
  page?: number;
}>;

/** A dismissal with its reason, its instant and whether it came after tip-off (DET-46, CL-DET-15). */
export type EventDismissal = Readonly<{
  reason: DismissalReason;
  at: EpochMs;
  isPostTipOff: boolean;
}>;

/** A line of the detected-events list (IHM-32). */
export type DetectedEventLine = Readonly<{
  id: number;
  playerId: string;
  playerName: string;
  eventTypeId: string;
  typeName: string;
  referenceAt: EpochMs;
  referenceDatePrecision: NonNullable<EventRow['referenceDatePrecision']>;
  createdAt: EpochMs;
  /** The reference article's outlet and retained instant, null when an owner's source dates it. */
  mainSource: Readonly<{ outletName: string; publishedAt: EpochMs }> | null;
  /** The highest model confidence, null when every result is the owner's (CL-DET-07). */
  detectionConfidence: number | null;
  classificationOrigin: ClassificationOrigin;
  status: DetectedState['detectedStatus'];
  dismissal: EventDismissal | null;
  marks: readonly DetectedEventMarkName[];
  sheet: SheetOfEvent | null;
  requests: readonly Readonly<{ id: number; reference: string }>[];
  caseStatus: CaseStatus | null;
  /** The version of the event, which a later save of it sends back (CL-IHM-18). */
  rowVersion: number;
}>;

/** An article attached to the event, with the result that attached it (DET-53, CA-DET-31). */
export type AttachedArticle = Readonly<{
  articleId: number;
  title: string;
  outletName: string;
  link: string;
  retainedPublishedAt: EpochMs;
  isReference: boolean;
  attachedAt: EpochMs;
  result: ResultProvenance &
    Readonly<{
      eventTypeId: string | null;
      detectionConfidence: number | null;
      justification: string | null;
    }>;
}>;

/** A detected event with its attached articles, the reference article among them (IHM-67). */
export type DetectedEventDetail = DetectedEventLine &
  Readonly<{ articles: readonly AttachedArticle[] }>;

const lineColumns = {
  id: events.id,
  playerId: events.playerId,
  playerName: followedPlayers.displayName,
  eventTypeId: events.eventTypeId,
  typeName: eventTypes.name,
  // A detected event always holds these four (events_detected_check).
  referenceAt: sql<Date>`${events.referenceAt}`.mapWith(events.referenceAt),
  referenceDatePrecision: sql<
    DetectedEventLine['referenceDatePrecision']
  >`${events.referenceDatePrecision}`,
  status: sql<DetectedEventLine['status']>`${events.detectedStatus}`,
  classificationOrigin: sql<ClassificationOrigin>`${events.classificationOrigin}`,
  createdAt: events.createdAt,
  rowVersion: events.rowVersion,
  dismissalReason: events.dismissalReason,
  dismissedAt: events.dismissedAt,
  detectionConfidence: events.detectionConfidence,
  sourceOutlet: articles.outletName,
  sourcePublishedAt: articles.retainedPublishedAt,
};

/** The events that still carry the stored mark `mark` (CL-DET-10). */
function markedWith(db: Reader, mark: StoredEventMark): SQL {
  const stillSet = and(
    eq(eventMarks.playerEventId, events.id),
    eq(eventMarks.mark, mark),
    eq(eventMarks.status, 'set'),
  );
  return exists(db.select({ id: eventMarks.id }).from(eventMarks).where(stillSet));
}

/** The condition of the filter on the detected events. */
function filtered(db: Reader, filter: DetectedEventsFilter): SQL | undefined {
  return and(
    eq(events.origin, 'detected'),
    filter.status === undefined ? undefined : eq(events.detectedStatus, filter.status),
    filter.playerId === undefined ? undefined : eq(events.playerId, filter.playerId),
    filter.eventTypeId === undefined ? undefined : eq(events.eventTypeId, filter.eventTypeId),
    filter.mark === undefined ? undefined : markedWith(db, filter.mark),
  );
}

/** The rows of the detected events that `where` keeps, newest first. */
function lineRows(db: Reader, where: SQL | undefined) {
  return db
    .select(lineColumns)
    .from(events)
    .innerJoin(followedPlayers, eq(followedPlayers.id, events.playerId))
    .innerJoin(eventTypes, eq(eventTypes.id, events.eventTypeId))
    .leftJoin(
      articleAttachments,
      and(
        eq(articleAttachments.playerEventId, events.id),
        eq(articleAttachments.isReference, true),
      ),
    )
    .leftJoin(articles, eq(articles.id, articleAttachments.articleId))
    .where(where)
    .orderBy(desc(events.createdAt), desc(events.id));
}

type LineRow = Awaited<ReturnType<typeof lineRows>>[number];

/**
 * The games the tip-off of the event is judged against (CL-DET-15, CL-DET-16): its case's
 * measured game, else the expected game after its reference instant, read only then.
 */
async function tipOffGames(
  db: Reader,
  row: LineRow,
  measuredGameStartAt: EpochMs | null,
): Promise<TipOffGames> {
  if (measuredGameStartAt !== null) {
    return { measuredGameStartAt, expectedGameStartAt: null };
  }
  const expected = await expectedGame(db, row.playerId, instant(row.referenceAt));
  return { measuredGameStartAt, expectedGameStartAt: expected?.game.scheduledStartAt ?? null };
}

type PageExtras = Readonly<{
  marks: ReadonlyMap<number, readonly { mark: StoredEventMark }[]>;
  requests: ReadonlyMap<number, readonly { id: number; reference: string }[]>;
}>;

/** The stored marks still set and the requests of the events `ids`, two statements. */
async function extrasOf(db: Reader, ids: readonly number[]): Promise<PageExtras> {
  const marks = await db
    .select({ eventId: eventMarks.playerEventId, mark: eventMarks.mark })
    .from(eventMarks)
    .where(and(inArray(eventMarks.playerEventId, [...ids]), eq(eventMarks.status, 'set')))
    .orderBy(asc(eventMarks.id));
  const requests = await db
    .select({
      eventId: backtestRequestEvents.playerEventId,
      id: backtestRequests.id,
      reference: backtestRequests.reference,
    })
    .from(backtestRequestEvents)
    .innerJoin(backtestRequests, eq(backtestRequests.id, backtestRequestEvents.backtestRequestId))
    .where(inArray(backtestRequestEvents.playerEventId, [...ids]))
    .orderBy(asc(backtestRequests.id));
  return {
    marks: Map.groupBy(marks, (row) => row.eventId),
    requests: Map.groupBy(requests, (row) => row.eventId),
  };
}

/** The reference article's outlet and instant, null when an owner's source dates the event. */
function mainSourceOf(row: LineRow): DetectedEventLine['mainSource'] {
  return row.sourceOutlet === null || row.sourcePublishedAt === null
    ? null
    : { outletName: row.sourceOutlet, publishedAt: instant(row.sourcePublishedAt) };
}

/** The dismissal of the event, placed before or after tip-off at this read (CL-DET-15). */
function dismissalOf(row: LineRow, games: TipOffGames): EventDismissal | null {
  return row.dismissalReason === null || row.dismissedAt === null
    ? null
    : {
        reason: row.dismissalReason,
        at: instant(row.dismissedAt),
        isPostTipOff: isPostTipOff(instant(row.dismissedAt), games),
      };
}

/** The stored marks still set, then the late-detection mark when it holds (DET-33, CL-DET-16). */
function marksOf(row: LineRow, extras: PageExtras, games: TipOffGames): DetectedEventMarkName[] {
  const stored = (extras.marks.get(row.id) ?? []).map(({ mark }) => mark);
  const createdAt = instant(row.createdAt);
  return isDetectedAfterTipOff({ createdAt, ...games })
    ? [...stored, 'detected_after_tip_off']
    : stored;
}

/** The line of one event, with the reads of its owners: its case, its sheet, its games. */
async function lineOf(db: Reader, row: LineRow, extras: PageExtras): Promise<DetectedEventLine> {
  const caseLine = await caseOfEvent(db, row.id);
  const sheet = await sheetOfEvent(db, row.id);
  const measuredGameStartAt = caseLine?.measuredGame?.scheduledStartAt ?? null;
  const games = await tipOffGames(db, row, measuredGameStartAt);
  return {
    id: row.id,
    playerId: row.playerId,
    playerName: row.playerName,
    eventTypeId: row.eventTypeId,
    typeName: row.typeName,
    referenceAt: instant(row.referenceAt),
    referenceDatePrecision: row.referenceDatePrecision,
    createdAt: instant(row.createdAt),
    mainSource: mainSourceOf(row),
    detectionConfidence: row.detectionConfidence,
    classificationOrigin: row.classificationOrigin,
    status: row.status,
    dismissal: dismissalOf(row, games),
    marks: marksOf(row, extras, games),
    sheet,
    requests: (extras.requests.get(row.id) ?? []).map(({ id, reference }) => ({ id, reference })),
    caseStatus: caseLine === null ? null : caseLine.status,
    rowVersion: row.rowVersion,
  };
}

/** The lines of the rows, one after the other: each calls its owners' reads. */
async function linesOf(db: Reader, rows: readonly LineRow[]): Promise<DetectedEventLine[]> {
  const extras = await extrasOf(
    db,
    rows.map(({ id }) => id),
  );
  const lines: DetectedEventLine[] = [];
  for (const row of rows) {
    lines.push(await lineOf(db, row, extras));
  }
  return lines;
}

/**
 * A page of the detected events, newest created first, `display.listPageSize` a page
 * (IHM-18, IHM-32, IHM-20, DET-32, DET-33, CL-DET-10, CL-DET-15, CL-DET-16), filtered by
 * status, player, type and a stored mark still set: each with its confidence or origin,
 * its marks, the late-detection mark derived from its measured game's scheduled start,
 * else its expected game's, the position of its dismissal against the same games, the
 * sheet and requests it triggered and its case's status. Four statements, then for each
 * line its case, its sheet and, without a measured game, its expected game.
 */
export async function detectedEvents(
  db: Reader,
  filter: DetectedEventsFilter = {},
): Promise<DetectionListPage<DetectedEventLine>> {
  const window = await pageWindow(db, filter.page);
  const rows = await lineRows(db, filtered(db, filter)).limit(window.limit).offset(window.offset);
  const page = pageOf(rows, window);
  return { ...page, items: await linesOf(db, page.items) };
}

/** The articles attached to the event, oldest retained first, each with its attaching result. */
async function attachedArticles(db: Reader, eventId: number): Promise<readonly AttachedArticle[]> {
  const rows = await db
    .select({
      articleId: articles.id,
      title: articles.title,
      outletName: articles.outletName,
      link: articles.link,
      retainedPublishedAt: articles.retainedPublishedAt,
      isReference: articleAttachments.isReference,
      attachedAt: articleAttachments.attachedAt,
      eventTypeId: classificationFacts.eventTypeId,
      detectionConfidence: classificationFacts.detectionConfidence,
      justification: classificationFacts.justification,
      ...provenanceColumns,
    })
    .from(articleAttachments)
    .innerJoin(articles, eq(articles.id, articleAttachments.articleId))
    .innerJoin(
      classificationFacts,
      eq(classificationFacts.id, articleAttachments.classificationFactId),
    )
    .innerJoin(
      classificationResults,
      eq(classificationResults.id, classificationFacts.classificationResultId),
    )
    .where(eq(articleAttachments.playerEventId, eventId))
    .orderBy(asc(articles.retainedPublishedAt), asc(articleAttachments.id));
  return rows.map((row) => ({
    articleId: row.articleId,
    title: row.title,
    outletName: row.outletName,
    link: row.link,
    retainedPublishedAt: instant(row.retainedPublishedAt),
    isReference: row.isReference,
    attachedAt: instant(row.attachedAt),
    result: {
      ...provenanceOf(row),
      eventTypeId: row.eventTypeId,
      detectionConfidence: row.detectionConfidence,
      justification: row.justification,
    },
  }));
}

/**
 * A detected event as its sheet shows it (IHM-67, DET-33, DET-53, DET-54, CA-DET-31): its
 * line of the list, and its attached articles, oldest retained first, the reference article
 * marked, each with the result that attached it, its type, confidence, justification and
 * provenance; null for an unknown event or one that detection did not create.
 */
export async function detectedEventDetail(
  db: Reader,
  eventId: number,
): Promise<DetectedEventDetail | null> {
  const rows = await lineRows(db, and(eq(events.id, eventId), eq(events.origin, 'detected')));
  const lines = await linesOf(db, rows);
  const [line] = lines;
  return line === undefined ? null : { ...line, articles: await attachedArticles(db, eventId) };
}

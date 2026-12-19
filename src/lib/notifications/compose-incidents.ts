// The composition of the incident messages and of the export reminder (TEL-15, TEL-23,
// TRV-54, CL-TEL-04, CL-TEL-08, CL-DET-05): the incidents of the message's facts as stored,
// open or closed, the cycle each belongs to, what they affect, and for the classification
// incident the queue as the detection counts it now.

import { asc, eq, inArray } from 'drizzle-orm';

import { lastExport } from '@/lib/backups';
import { incidents, journalEntries, pressSources } from '@/lib/db';
import { classificationChain, classificationIncidentSummary } from '@/lib/detection';
import { listOpen } from '@/lib/incidents';
import { paths } from '@/lib/navigation';
import { err, ok } from '@/lib/result';
import { toEpochMs } from '@/lib/time';
import { valueLabel } from '@/lib/wording';

import { cycleOf, doesEndCycle, PRESS_KINDS } from './compose-incident-cycles';
import { factState, instant, messageGame, present, teamName } from './compose-reads';

import type { ComposeContext, ComposeOutcome, FactRow, Reader } from './compose-reads';
import type { IncidentData, NotifiedIncidentKind } from './templates/data';
import type { IncidentKind } from '@/lib/incidents';
import type { EpochMs } from '@/lib/time';

type IncidentRow = typeof incidents.$inferSelect;

// The incident kinds that no message announces (glossary section 9.2).
const UNNOTIFIED: ReadonlySet<IncidentKind> = new Set<IncidentKind>([
  'feed_too_short',
  'quota_warning',
  'database_volume_warning',
  'telegram_link_broken',
  'export_reminder',
]);

function isNotified(kind: IncidentKind): kind is NotifiedIncidentKind {
  return !UNNOTIFIED.has(kind);
}

/** The incidents of the message's facts, in the order of their facts. */
async function incidentsOf(
  context: ComposeContext,
  facts: readonly FactRow[],
): Promise<readonly IncidentRow[]> {
  const ids = facts.map((fact) => present(fact.incidentId, 'incident'));
  const rows = await context.db.select().from(incidents).where(inArray(incidents.id, ids));
  return ids.flatMap((id) => rows.filter((row) => row.id === id));
}

/**
 * What the incidents affect (CL-TEL-04): the outlet names of their press sources, read
 * through `@/lib/db` since the identifier is all the incident keeps, or the label of the
 * service a quota incident names; nothing for the others, whose nature says it all.
 */
async function subjectsOf(db: Reader, rows: readonly IncidentRow[]): Promise<readonly string[]> {
  const sourceIds = rows
    .filter((row) => PRESS_KINDS.has(row.kind))
    .map((row) => Number(row.causeKey));
  const sources =
    sourceIds.length === 0
      ? []
      : await db
          .select({ id: pressSources.id, outletName: pressSources.outletName })
          .from(pressSources)
          .where(inArray(pressSources.id, sourceIds));
  const outlets = sourceIds.flatMap((id) =>
    sources.filter((source) => source.id === id).map((source) => source.outletName),
  );
  const roles: string[] = [];
  for (const row of rows) {
    // Only a quota incident names a service (operations.md, `incidents.service_role`).
    if (row.serviceRole !== null) {
      roles.push(valueLabel('ServiceRole', row.serviceRole));
    }
  }
  return [...new Set([...outlets, ...roles])];
}

/**
 * The screen an incident message opens (CL-TEL-02): the press sources for a source's
 * incident, else the first journal entry of the incident, else the journal.
 */
async function urlOf(context: ComposeContext, row: IncidentRow): Promise<string> {
  if (PRESS_KINDS.has(row.kind)) {
    return context.url(paths.pressSources());
  }
  const [entry] = await context.db
    .select({ id: journalEntries.id })
    .from(journalEntries)
    .where(eq(journalEntries.incidentId, row.id))
    .orderBy(asc(journalEntries.id))
    .limit(1);
  return context.url(paths.journal(entry?.id));
}

/**
 * The classification incident's content (CL-TEL-04, CL-DET-05, DET-11): the articles waiting
 * to be classified, the nearest player with his game, the planned resumption and the cause,
 * as the detection reads them now; none for another incident, or once none of the incidents
 * `current` that the message covers is the open one.
 */
async function classificationOf(
  context: ComposeContext,
  row: IncidentRow,
  current: ReadonlySet<number>,
): Promise<IncidentData['classification']> {
  if (row.kind !== 'quota_reached' || row.serviceRole !== 'language_model') {
    return null;
  }
  const summary = await classificationIncidentSummary(
    context.db,
    await classificationChain(context.db),
  );
  if (summary === null || !current.has(summary.incidentId)) {
    return null;
  }
  const { nearest } = summary;
  let nearestPlayer: NonNullable<IncidentData['classification']>['nearestPlayer'] = null;
  if (nearest.kind === 'game') {
    const { game } = nearest;
    nearestPlayer = {
      playerName: nearest.displayName,
      game: messageGame(
        { ...game, scheduledStartAt: toEpochMs(game.scheduledStartAt) },
        await teamName(context.db, game.opponentTeamId),
        game.venue === 'home',
      ),
    };
  }
  return {
    waitingArticles: summary.eligible,
    nearestPlayer,
    plannedResumeAt: summary.plannedResumptionAt,
    cause: summary.cause,
  };
}

/** The first incident of a message and its kind, which every incident of the message shares. */
function firstOf(rows: readonly IncidentRow[]): Readonly<{
  first: IncidentRow;
  kind: NotifiedIncidentKind;
}> | null {
  const [first] = rows;
  if (first === undefined) {
    return null;
  }
  const { kind } = first;
  if (!isNotified(kind)) {
    throw new Error(`An incident message names the unannounced incident kind ${kind}.`);
  }
  return { first, kind };
}

/** The instant the first of `rows` opened. */
function earliestOpening(rows: readonly IncidentRow[]): EpochMs {
  const openings = rows.map((row) => instant(row.openedAt));
  return toEpochMs(Math.min(...openings));
}

/**
 * The start of incidents, or their reminder (TEL-15, CL-TEL-04, CL-TEL-08, CL-DET-05): their
 * nature, since when, what they affect and the classification queue's state. A start holds
 * while its incident is open: one that ended before the start was sent makes it moot (TEL-23,
 * §1.7). A reminder holds while an incident of its cycle is open, the first one or a later one
 * that reopened it within the recurrence window, and its queue is that of the open one. No
 * incident has a game.
 */
export async function composeIncident(
  context: ComposeContext,
  kind: 'incident_start' | 'incident_reminder',
): Promise<ComposeOutcome> {
  const rows = await incidentsOf(context, context.facts);
  const found = firstOf(rows);
  if (found === null) {
    return err('fact_not_found');
  }
  const openRows = await listOpen(context.db);
  const open = new Set(openRows.map((incident) => incident.id));
  const covered = new Set<number>();
  const holding = new Map<number, boolean>();
  for (const row of rows) {
    const { members } =
      kind === 'incident_start' ? { members: [row] } : await cycleOf(context.db, row);
    for (const member of members) {
      covered.add(member.id);
    }
    holding.set(
      row.id,
      members.some((member) => open.has(member.id)),
    );
  }
  const url = await urlOf(context, found.first);
  return ok({
    data: {
      kind,
      incidentKind: found.kind,
      subjects: await subjectsOf(context.db, rows),
      since: earliestOpening(rows),
      classification: await classificationOf(context, found.first, covered),
      url,
    },
    url,
    facts: context.facts.map((fact) =>
      factState(fact, holding.get(present(fact.incidentId, 'incident')) === true, false),
    ),
  });
}

/**
 * The end of an incident cycle whose start was sent (TEL-15, CL-TEL-08): its nature, what it
 * affected, and the whole interruption, from the first start of its cycle to the closing of
 * the fact's incident. The fact holds once every incident of the cycle is closed and none of
 * its kind and subject reopened the cycle after it (domain model §1.7, §2.2).
 */
export async function composeIncidentEnd(
  context: ComposeContext,
  fact: FactRow,
): Promise<ComposeOutcome> {
  const rows = await incidentsOf(context, [fact]);
  const found = present(firstOf(rows), 'incident');
  const closing = found.first;
  const cycle = await cycleOf(context.db, closing);
  const closedAt = closing.closedAt === null ? null : instant(closing.closedAt);
  const url = await urlOf(context, closing);
  return ok({
    data: {
      kind: 'incident_end',
      incidentKind: found.kind,
      subjects: await subjectsOf(context.db, rows),
      startedAt: instant(cycle.first.openedAt),
      endedAt: closedAt ?? context.now,
      url,
    },
    url,
    facts: [factState(fact, doesEndCycle(cycle, closing), false)],
  });
}

/**
 * The reminder to export the data (TRV-54, H-TEL-07): the instant of the last export, none
 * yet when null, and the screen that exports. The fact holds while its reminder is open.
 */
export async function composeExportReminder(
  context: ComposeContext,
  fact: FactRow,
): Promise<ComposeOutcome> {
  const [found] = await incidentsOf(context, [fact]);
  const row = present(found, 'incident');
  const exportUrl = context.url(paths.status());
  return ok({
    data: { kind: 'export_reminder', lastExportAt: await lastExport(context.db), exportUrl },
    url: exportUrl,
    facts: [factState(fact, row.status === 'open', false)],
  });
}

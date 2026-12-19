// The incident cycle that the incident messages follow (TEL-15, CL-TEL-08, notifications
// domain model §1.7): derived at each composition from the core's incidents, never stored.

import { and, asc, eq } from 'drizzle-orm';

import { incidents } from '@/lib/db';
import { getParam } from '@/lib/params';

import { present } from './compose-reads';

import type { Reader } from './compose-reads';
import type { IncidentKind } from '@/lib/incidents';

type IncidentRow = typeof incidents.$inferSelect;

/**
 * The kinds of the incidents of one press source, whose `cause_key` is the source's identifier
 * (operations.md §1.3).
 */
export const PRESS_KINDS: ReadonlySet<IncidentKind> = new Set<IncidentKind>([
  'press_source_down',
  'press_source_silent',
]);

// The kinds whose incidents have an object, their `cause_key`: a press source or a quota's
// service; the incidents of any other kind share one subject, their kind (domain model §1.7).
const KINDS_WITH_OBJECT: ReadonlySet<IncidentKind> = new Set<IncidentKind>([
  ...PRESS_KINDS,
  'quota_reached',
]);

const MS_PER_HOUR = 3_600_000;

/** The incidents of one cycle, in the order they opened, the first identifying it. */
type Cycle = Readonly<{ members: readonly IncidentRow[]; first: IncidentRow }>;

/**
 * Whether `next` continues the cycle of `previous` (CL-TEL-08, domain model §1.7): it opened
 * while `previous` was open or before it had stayed closed the recurrence window `graceMs`.
 */
const doesContinue = (previous: IncidentRow, next: IncidentRow, graceMs: number): boolean =>
  previous.closedAt === null || next.openedAt.getTime() < previous.closedAt.getTime() + graceMs;

/**
 * The cycle of the incident `row` (TEL-15, CL-TEL-08, domain model §1.7): the incidents of
 * its kind and subject, the same press source or quota service, each opened within the
 * recurrence window of the previous one's closing, from the first start to the last so far.
 */
export async function cycleOf(db: Reader, row: IncidentRow): Promise<Cycle> {
  const sameKind = eq(incidents.kind, row.kind);
  const all = await db
    .select()
    .from(incidents)
    .where(
      KINDS_WITH_OBJECT.has(row.kind)
        ? and(sameKind, eq(incidents.causeKey, row.causeKey))
        : sameKind,
    )
    .orderBy(asc(incidents.openedAt), asc(incidents.id));
  const graceMs = (await getParam(db, 'notifications.incidentRecurrenceGraceHours')) * MS_PER_HOUR;
  const at = all.findIndex((incident) => incident.id === row.id);
  let start = at;
  while (
    start > 0 &&
    doesContinue(present(all[start - 1], 'incident'), present(all[start], 'incident'), graceMs)
  ) {
    start -= 1;
  }
  let end = at;
  while (
    end + 1 < all.length &&
    doesContinue(present(all[end], 'incident'), present(all[end + 1], 'incident'), graceMs)
  ) {
    end += 1;
  }
  const members = all.slice(start, end + 1);
  return { members, first: present(members[0], 'incident') };
}

/** The instant `row` closed, or the end of time while it is open. */
const closingOf = (row: IncidentRow): number => row.closedAt?.getTime() ?? Infinity;

/**
 * Whether the closing of `row` ended its whole cycle (TEL-15, CL-TEL-08, domain model §1.7,
 * §2.2): every incident of the cycle is closed, and none closed after `row`, as one that
 * reopened the cycle within the recurrence window would have done.
 */
export function doesEndCycle(cycle: Cycle, row: IncidentRow): boolean {
  let last = row;
  for (const member of cycle.members) {
    if (closingOf(member) >= closingOf(last)) {
      last = member;
    }
  }
  return closingOf(last) !== Infinity && last.id === row.id;
}

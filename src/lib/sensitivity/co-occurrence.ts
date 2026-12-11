// The co-occurrence of cases (SEN-06, CL-SEN-06, CL-SEN-29): the types that share a case's
// measured game, read for any number of cases in one statement.
import { and, asc, eq, inArray, ne } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';

import { cases, eventTypes } from '@/lib/db';

import type { Database, Transaction } from '@/lib/db';
import type { CaseId } from '@/lib/stats-engine';

/** The other cases of the player, which a case may share its game with. */
const otherCases = alias(cases, 'other_case');

/**
 * The types that each of the cases `caseIds` co-occurs with, in one read whatever the number
 * of cases (SEN-06, CL-SEN-06, CL-SEN-29, CL-SUI-06): the types of the player's other cases
 * on the case's measured game, whatever their state, each once (the unique index of a
 * player, a type and a game) in ascending identifier. A case shares its game only with the
 * cases of a validated type, whatever the status of its own type; a case without a game, an
 * identifier that names no case and a case of another player on the same game share none.
 * The map holds one key per distinct identifier given, in the order given, with an empty
 * list where there is no such type; an empty list of identifiers sends no statement.
 */
export async function coOccurringTypeIds(
  db: Database | Transaction,
  caseIds: readonly CaseId[],
): Promise<ReadonlyMap<CaseId, readonly string[]>> {
  const distinctIds = [...new Set(caseIds)];
  if (distinctIds.length === 0) {
    return new Map();
  }
  const shared = await db
    .select({ caseId: cases.id, typeId: otherCases.eventTypeId })
    .from(cases)
    .innerJoin(
      otherCases,
      and(
        eq(otherCases.playerId, cases.playerId),
        eq(otherCases.measuredGameId, cases.measuredGameId),
        ne(otherCases.eventTypeId, cases.eventTypeId),
      ),
    )
    .innerJoin(eventTypes, eq(eventTypes.id, otherCases.eventTypeId))
    .where(and(inArray(cases.id, distinctIds), eq(eventTypes.status, 'validated')))
    .orderBy(asc(otherCases.eventTypeId));
  const sharedBy = Map.groupBy(shared, ({ caseId }) => caseId);
  return new Map(
    distinctIds.map((id): [CaseId, readonly string[]] => [
      id,
      (sharedBy.get(id) ?? []).map(({ typeId }) => typeId),
    ]),
  );
}

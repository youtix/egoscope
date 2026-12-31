import { z } from 'zod';

import { caseTriggeredCriteria, eventTypes } from '@/lib/db';

import type { ProfileFacts } from './sheet-sensitivity-facts';
import type { SheetSnapshot } from '@/lib/alerts';
import type { ConfidenceStepDownReason } from '@/lib/stats-engine';

const COUNT = z.number().int().nonnegative();
const CRITERIA = caseTriggeredCriteria.criterion.enumValues;
// Every reason that the engine gives, which exports their type alone.
const REASONS = [
  'high_dispersion',
  'high_doubtful_share',
  'fragile_verdict',
  'dominant_player',
] as const satisfies readonly ConfidenceStepDownReason[];
const WARNING = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('confounder_not_separable'),
    criterion: z.enum(eventTypes.switchedOffCriterion.enumValues),
  }),
  z.object({ kind: z.literal('all_excluded_for_unusual_stakes') }),
  z.object({ kind: z.literal('birthday_not_recorded') }),
  z.object({ kind: z.literal('birthday_counted_from'), season: z.string() }),
  z.object({ kind: z.literal('team_history_from'), season: z.string() }),
]);
// The frozen detail of a profile, as the production of the sheets writes it. Its notices are
// no fact of the block, and a key that is missing is a fact that the profile does not have.
const DETAIL = z.object({
  confidenceStepDownReasons: z.array(z.enum(REASONS)).default([]),
  earlierVersionCaseCount: COUNT.default(0),
  warnings: z.array(WARNING).default([]),
  excludedReasons: z.partialRecord(z.enum(CRITERIA), COUNT).default({}),
  isIncomplete: z.boolean().default(false),
});

/** The stored detail read by its schema; an unreadable one is a bug, whose error names the key and never its value. */
function detailOf(snapshot: SheetSnapshot | null): z.infer<typeof DETAIL> {
  const parsed = DETAIL.safeParse(snapshot?.detail ?? {});
  if (!parsed.success) {
    const key = parsed.error.issues[0]?.path[0] ?? 'detail';
    throw new Error(`The frozen detail of a profile cannot be read: ${String(key)}.`);
  }
  return parsed.data;
}

/**
 * The facts that a section's frozen profile keeps in its detail (ALE-09, ALE-19, SEN-25,
 * SEN-33, SEN-46): why its confidence is lower, its warnings, whether its coverage is
 * incomplete, its cases on an earlier sheet version, and its excluded cases by criterion,
 * in the order of the criteria. A section without a profile has none.
 */
export function frozenFactsOf(snapshot: SheetSnapshot | null): ProfileFacts {
  const detail = detailOf(snapshot);
  return {
    confidenceReasons: detail.confidenceStepDownReasons,
    warnings: detail.warnings,
    isIncompleteProfile: detail.isIncomplete,
    earlierVersionCaseCount: detail.earlierVersionCaseCount,
    excludedByCriterion: CRITERIA.flatMap((criterion) => {
      const count = detail.excludedReasons[criterion] ?? 0;
      return count === 0 ? [] : { criterion, count };
    }),
  };
}

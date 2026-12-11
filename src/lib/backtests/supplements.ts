// The supplements that the app proposes and creates only once the owner accepts them
// (CL-BKT-25): one limited to a research type that a profiled player's coverage has no
// counting period for, after its validation, reactivation or broadening (BKT-05,
// CL-BKT-26), and one for what his imports left uncovered of their requests' plans
// (BKT-06, CL-BKT-07). Both are derived whenever they are read (supplement-states.ts),
// never stored; supplement-acceptance.ts, beside this file for the size limits, creates
// the one that the owner accepts. The counting periods, first uncovered days and extents
// are the engine's (CL-BKT-05); dates are calendar dates written YYYY-MM-DD.
import 'server-only';

import { getParam } from '@/lib/params';
import {
  firstUncoveredOn,
  incompleteImportSupplement,
  isTypeSupplementNeeded,
} from '@/lib/stats-engine';
import { now, userDay } from '@/lib/time';

import { latestOf } from './coverage';
import { readStates } from './supplement-states';

import type { Reader } from './request-reads';
import type { OpenRequest } from './request-write';
import type { ImportPlan, PlayerState, ProposalContext } from './supplement-states';
import type { CoveredResearchType, IsoDate } from '@/lib/stats-engine';
import type { TypeRef, ValidatedSheet } from '@/lib/taxonomy';
import type { EpochMs } from '@/lib/time';

/**
 * What a proposal offers (BKT-05, BKT-07, CL-BKT-26): to create the supplement; or, for a
 * player with a request to do, that request's update when the update would add a type of
 * the proposal (CL-BKT-08 step 1), otherwise to wait until it is imported or canceled.
 */
export type SupplementOffer =
  Readonly<{ action: 'create' }> | Readonly<{ action: 'update' | 'wait'; request: OpenRequest }>;

/**
 * A type that the supplement after an incomplete import asks, from its first uncovered
 * day, null while unknown, to the day the owner accepts it (CL-BKT-07).
 */
export type UncoveredType = Readonly<{ eventType: TypeRef; firstUncoveredOn: IsoDate | null }>;

/**
 * A proposed supplement for a profiled player (BKT-05, BKT-06): limited to one research
 * type over his whole career, or covering what his imports left uncovered, named after
 * the latest import that left a gap.
 */
export type SupplementProposal = Readonly<{
  player: Readonly<{ id: string; displayName: string }>;
  offer: SupplementOffer;
}> &
  (
    | Readonly<{ proposal: 'type'; eventType: TypeRef }>
    | Readonly<{ proposal: 'incomplete_import'; importId: number; types: readonly UncoveredType[] }>
  );

/** Which proposals a read gives: those of one research type, of one player, or all of them. */
export type ProposalScope = Readonly<{ eventTypeId?: string; playerId?: string }>;

function typeRef(sheet: ValidatedSheet): TypeRef {
  return { id: sheet.id, name: sheet.name };
}

/** The player's coverage of a research type, which the engine reads (CL-BKT-05). */
export function covered(
  state: PlayerState,
  context: ProposalContext,
  typeId: string,
): CoveredResearchType {
  return {
    eventTypeId: typeId,
    // The sheets are those of the research types only (CL-BKT-03).
    isCalendarDerived: false,
    coveredPeriods: state.periods.filter((period) => period.eventTypeId === typeId),
    latestBroadeningVersion: latestOf(context.broadening.get(typeId)),
  };
}

/**
 * Create, or, with a request to do, its update when the update adds one of `typeIds`, a
 * type validated or reactivated after its creation that it does not plan (CL-BKT-08
 * step 1), else wait (CL-BKT-26).
 */
function offerOf(
  state: PlayerState,
  context: ProposalContext,
  typeIds: readonly string[],
): SupplementOffer {
  const { toDo } = state;
  if (toDo === undefined) {
    return { action: 'create' };
  }
  const isAdded = (typeId: string) => {
    // Every validated type has moved to validated (TAX-20); a type that no move records,
    // which only a test's fixture writes, has nothing to add.
    const validatedAt = context.validations.get(typeId)?.at;
    return !toDo.planned.has(typeId) && validatedAt !== undefined && validatedAt > toDo.createdAt;
  };
  return {
    action: typeIds.some((typeId) => isAdded(typeId)) ? 'update' : 'wait',
    request: toDo.request,
  };
}

/** The research types his coverage has no counting period for (BKT-05, CL-BKT-26). */
function typeProposals(
  state: PlayerState,
  context: ProposalContext,
): readonly SupplementProposal[] {
  const { id, displayName } = state.player;
  return context.sheets
    .filter((sheet) => isTypeSupplementNeeded(covered(state, context, sheet.id)))
    .map((sheet) => ({
      player: { id, displayName },
      proposal: 'type',
      eventType: typeRef(sheet),
      offer: offerOf(state, context, [sheet.id]),
    }));
}

/**
 * Whether an import left a day of its request's plan uncovered (BKT-06, BKT-15): a type
 * it planned, still validated, whose first uncovered day, or an unknown one, comes no
 * later than the plan's last day; it stays so until that day is covered, whatever was
 * imported since (CL-BKT-26). Each type is measured as the request planned it: by the
 * periods that count for the version of its sheet that the request took (CL-BKT-05
 * rule 1), so that a broadening since then, which BKT-05 proposes under the type alone
 * (CL-BKT-25), leaves no gap in an import that had none.
 */
function isIncomplete(state: PlayerState, context: ProposalContext, plan: ImportPlan): boolean {
  const firstGameOn = state.player.firstNbaGameOn ?? undefined;
  return context.sheets.some((sheet) => {
    const plannedVersion = plan.planned.get(sheet.id);
    if (plannedVersion === undefined) {
      return false;
    }
    const broadenedBy = context.broadening.get(sheet.id) ?? [];
    const asPlanned = {
      ...covered(state, context, sheet.id),
      latestBroadeningVersion: latestOf(broadenedBy.filter((version) => version <= plannedVersion)),
    };
    const first = firstUncoveredOn(asPlanned, firstGameOn);
    return first === undefined || first <= plan.planEnd;
  });
}

/**
 * What his imports left uncovered (BKT-06, CL-BKT-07): while one of them left a gap in
 * its plan, the supplement that asks every type that those imports planned, still
 * validated, with a day uncovered up to `day`, each from its first uncovered day, named
 * after the latest of them; nothing once those gaps are covered, nor while no day is
 * uncovered up to `day`. Its acceptance on `day` creates exactly these types.
 */
function importProposals(
  state: PlayerState,
  context: ProposalContext,
  day: IsoDate,
): readonly SupplementProposal[] {
  const incomplete = state.imports.filter((plan) => isIncomplete(state, context, plan));
  const [latest] = incomplete;
  if (latest === undefined) {
    return [];
  }
  const planned = context.sheets.filter((sheet) =>
    incomplete.some((plan) => plan.planned.has(sheet.id)),
  );
  const extent = incompleteImportSupplement(
    planned.map((sheet) => covered(state, context, sheet.id)),
    state.player.firstNbaGameOn ?? undefined,
    day,
  );
  if (!extent.ok) {
    return [];
  }
  const types = planned.flatMap((sheet) => {
    const type = extent.requestedTypes.find((one) => one.eventTypeId === sheet.id);
    return type === undefined
      ? []
      : { eventType: typeRef(sheet), firstUncoveredOn: type.periodStartOn ?? null };
  });
  const { id, displayName } = state.player;
  return [
    {
      player: { id, displayName },
      proposal: 'incomplete_import',
      importId: latest.importId,
      types,
      offer: offerOf(
        state,
        context,
        types.map((type) => type.eventType.id),
      ),
    },
  ];
}

/**
 * A player's proposals read on `day`, the owner's (CL-BKT-10): his type proposals, then
 * his incomplete-import proposal (BKT-05, BKT-06).
 */
export function proposalsOf(
  state: PlayerState,
  context: ProposalContext,
  day: IsoDate,
): readonly SupplementProposal[] {
  return [...typeProposals(state, context), ...importProposals(state, context, day)];
}

/** The owner's day of an instant, which ends a supplement's periods (CL-BKT-10). */
export async function ownerDay(db: Reader, at: EpochMs): Promise<IsoDate> {
  return userDay(at, await getParam(db, 'display.timeZone'));
}

/**
 * The proposed supplements, derived from the coverage whenever they are read and never
 * stored (BKT-05, BKT-06, CL-BKT-25, CL-BKT-26, C-8), with no network call and no
 * recalculation, in a fixed number of queries: for each profiled player who is not
 * withdrawn, by name, one per validated research type that his coverage has no counting
 * period for, whatever the order of his imports and of its validation, reactivation or
 * broadening, a calendar-derived type never; then, while one of his imports left a day
 * of its request's plan uncovered, the one that asks what accepting it today, the
 * owner's day, would create (CL-BKT-07). Each says what it offers: the creation, or,
 * with a request to do, its update or the wait (CL-BKT-26). `scope` narrows them to one
 * player, or to one type's proposals, which are what the type screens list.
 */
export async function proposedSupplements(
  db: Reader,
  scope: ProposalScope = {},
): Promise<readonly SupplementProposal[]> {
  const { eventTypeId, playerId } = scope;
  const today = await ownerDay(db, now());
  const { context, states } = await readStates(db, playerId);
  return states
    .flatMap((state) => proposalsOf(state, context, today))
    .filter(
      (proposal) =>
        eventTypeId === undefined ||
        (proposal.proposal === 'type' && proposal.eventType.id === eventTypeId),
    );
}

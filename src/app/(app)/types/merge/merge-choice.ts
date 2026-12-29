import { err, ok } from '@/lib/result';
import { getType, listByStatus } from '@/lib/taxonomy';
import { sentence } from '@/lib/wording';

import { SURVIVOR_PARAMETER, TYPE_PARAMETER } from './merge-fields';

import type { MergeChoice } from './merge-fields';
import type { Database } from '@/lib/db';
import type { Result } from '@/lib/result';
import type { EventTypeStatus, TypeDetail, TypeRef } from '@/lib/taxonomy';
import type { Route } from 'next';

// The fewest types that a merge takes: a surviving type and one absorbed type (TAX-27).
const MINIMUM_MERGED_TYPES = 2;

/**
 * A choice that holds (TAX-27): the surviving type and the absorbed types, in the order
 * given, each as `getType` read it, its sheet and its row version among them.
 */
export type ChosenTypes = Readonly<{ survivor: TypeDetail; absorbed: readonly TypeDetail[] }>;

/** Why a choice of types to merge is refused; a refusal about a type that still exists names it. */
export type ChoiceRefusal =
  | Readonly<{ kind: 'too_few_types' }>
  | Readonly<{ kind: 'no_survivor' }>
  | Readonly<{ kind: 'survivor_not_chosen' }>
  | Readonly<{ kind: 'no_longer_exists'; typeId: string }>
  | Readonly<{ kind: 'not_validated'; typeId: string; name: string; status: EventTypeStatus }>
  | Readonly<{ kind: 'calendar_derived'; typeId: string; name: string }>;

/**
 * What the merge screen shows: the choice, with what is still offered of an earlier one; the
 * chosen types; or, with fewer than two types to offer, that no merge can be chosen.
 */
export type MergeScreenState =
  | Readonly<{ kind: 'none_to_merge' }>
  | Readonly<{
      kind: 'choose';
      candidates: readonly TypeRef[];
      ticked: readonly string[];
      survivor: string | undefined;
      message: string | undefined;
    }>
  | Readonly<{ kind: 'chosen'; chosen: ChosenTypes }>;

/** The search parameters of a page, as Next.js gives them. */
export type SearchParams = Readonly<Record<string, string | readonly string[] | undefined>>;

/** The type of `typeId` as `getType` read it, or why it cannot be merged (CL-TAX-20). */
function judgedType(typeId: string, type: TypeDetail | null): Result<TypeDetail, ChoiceRefusal> {
  if (type === null) {
    return err({ kind: 'no_longer_exists', typeId });
  }
  if (type.status !== 'validated') {
    return err({ kind: 'not_validated', typeId, name: type.sheet.name, status: type.status });
  }
  return type.calendarDerivation === null
    ? ok(type)
    : err({ kind: 'calendar_derived', typeId, name: type.sheet.name });
}

/**
 * The surviving type of a choice of the `distinct` types, if its shape holds (TAX-27): two
 * types or more, a surviving type, and that type among them.
 */
function survivorOf(
  distinct: readonly string[],
  survivor: string | undefined,
): Result<string, ChoiceRefusal> {
  if (distinct.length < MINIMUM_MERGED_TYPES) {
    return err({ kind: 'too_few_types' });
  }
  if (survivor === undefined) {
    return err({ kind: 'no_survivor' });
  }
  return distinct.includes(survivor) ? ok(survivor) : err({ kind: 'survivor_not_chosen' });
}

/**
 * Whether `choice` holds (TAX-27, CL-TAX-20), judged in the order of `taxonomy.merge`, which
 * judges the same faults again at the save: first its shape, before any read (fewer than two
 * distinct types, the same identifier given twice counting once, no surviving type, a
 * surviving type outside the chosen types), then type by type as `getType` reads it, the
 * surviving type first and the others in the order given: a type gone or never there, one
 * that is not validated, one derived from the calendar, which takes part in no merge.
 */
export async function checkChoice(
  db: Database,
  { typeIds, survivor }: MergeChoice,
): Promise<Result<ChosenTypes, ChoiceRefusal>> {
  const distinct = [...new Set(typeIds)];
  const shaped = survivorOf(distinct, survivor);
  if (!shaped.ok) {
    return shaped;
  }
  const judgedSurvivor = judgedType(shaped.value, await getType(db, shaped.value));
  if (!judgedSurvivor.ok) {
    return judgedSurvivor;
  }
  const judgedAbsorbed = await Promise.all(
    distinct
      .filter((typeId) => typeId !== shaped.value)
      .map(async (typeId) => judgedType(typeId, await getType(db, typeId))),
  );
  const absorbed: TypeDetail[] = [];
  for (const judged of judgedAbsorbed) {
    if (!judged.ok) {
      return judged;
    }
    absorbed.push(judged.value);
  }
  return ok({ survivor: judgedSurvivor.value, absorbed });
}

/** The sentence that tells the owner why `refusal` refuses the choice, and how to put it right (TAX-27, CL-TAX-20). */
export function refusalSentence(refusal: ChoiceRefusal): string {
  switch (refusal.kind) {
    case 'too_few_types': {
      return sentence('taxonomy.mergeTooFewTypes');
    }
    case 'no_survivor': {
      return sentence('taxonomy.mergeNoSurvivor');
    }
    case 'survivor_not_chosen': {
      return sentence('taxonomy.mergeSurvivorNotChosen');
    }
    case 'no_longer_exists': {
      return sentence('taxonomy.mergeTypeGone');
    }
    case 'not_validated': {
      return sentence('taxonomy.mergeTypeNotValidated', { type: refusal.name });
    }
    case 'calendar_derived': {
      return sentence('taxonomy.mergeTypeCalendarDerived', { type: refusal.name });
    }
  }
}

/**
 * The address of the chosen types (TAX-27): /types/merge with `type` once per chosen type,
 * the surviving type first, and `survivor` once, each identifier as the database gives it.
 */
export function chosenAddress({ survivor, absorbed }: ChosenTypes): Route {
  const parameters = new URLSearchParams(
    [survivor, ...absorbed].map((type) => [TYPE_PARAMETER, type.id]),
  );
  parameters.append(SURVIVOR_PARAMETER, survivor.id);
  return `/types/merge?${parameters.toString()}`;
}

/**
 * The types that the first step offers (TAX-27, CL-TAX-20): the validated types that are not
 * derived from the calendar, in the order of the taxonomy.
 */
async function candidatesOf(db: Database): Promise<readonly TypeRef[]> {
  const groups = await listByStatus(db);
  return groups
    .filter((group) => group.status === 'validated')
    .flatMap((group) => group.types)
    .filter((type) => type.calendarDerivation === null)
    .map(({ id, name }) => ({ id, name }));
}

/** The choice that the address's `params` names: `type` once or more, and `survivor` once, a list counting as none. */
function choiceFromAddress(params: SearchParams): MergeChoice {
  const types = params[TYPE_PARAMETER];
  const survivor = params[SURVIVOR_PARAMETER];
  return {
    typeIds: types === undefined ? [] : [types].flat(),
    survivor: typeof survivor === 'string' ? survivor : undefined,
  };
}

/**
 * What tells the choice that the address of `params` names from any other (TAX-27): its
 * identifiers alone, the surviving type's first, each absorbed type once, so that a type
 * changed or withdrawn since leaves it the same; undefined for an address without a choice.
 */
export function addressChoice(params: SearchParams): string | undefined {
  const { typeIds, survivor } = choiceFromAddress(params);
  return survivor === undefined && typeIds.length === 0
    ? undefined
    : JSON.stringify([survivor ?? null, ...new Set(typeIds.filter((id) => id !== survivor))]);
}

/**
 * The merge screen at the address of `params` (TAX-27, CL-TAX-20, IHM-56): with fewer than
 * two types to offer and no choice that holds, no merge to choose; without a choice, the
 * first step with nothing ticked; with a choice that holds on the database, the chosen
 * types; with one that no longer holds, the first step again with its reason, and the part of
 * the choice that it still offers ticked. Writes nothing.
 */
export async function mergeScreen(db: Database, params: SearchParams): Promise<MergeScreenState> {
  const isAsked = params[TYPE_PARAMETER] !== undefined || params[SURVIVOR_PARAMETER] !== undefined;
  const choice = choiceFromAddress(params);
  const checked = isAsked ? await checkChoice(db, choice) : undefined;
  if (checked?.ok === true) {
    return { kind: 'chosen', chosen: checked.value };
  }
  const candidates = await candidatesOf(db);
  if (candidates.length < MINIMUM_MERGED_TYPES) {
    return { kind: 'none_to_merge' };
  }
  const offered = new Set(candidates.map((type) => type.id));
  return {
    kind: 'choose',
    candidates,
    ticked: choice.typeIds.filter((typeId) => offered.has(typeId)),
    survivor:
      choice.survivor !== undefined && offered.has(choice.survivor) ? choice.survivor : undefined,
    message: checked === undefined ? undefined : refusalSentence(checked.error),
  };
}

import { z } from 'zod';

import { variantsOf } from '@/lib/screen-parts';
import { parseIsoDate } from '@/lib/time';

import type { BirthdayChangePreview } from '@/lib/calendar-events';
import type { Birthday, NewNameVariant } from '@/lib/players';
import type { PlayerPage, SharedName } from '@/lib/screen-parts';
import type { FieldErrors, SelectOption } from '@/lib/ui';

// The names of the fields that the identity form sends and that its Server Action reads:
// his display name, his current team, and his day and month of birth. `variantField` of
// `@/lib/screen-parts` names those of his name variants.
export const NAME_FIELD = 'displayName';
export const TEAM_FIELD = 'team';
export const BIRTHDAY_FIELD = 'birthday';

/** The value of the team choice "Without team" and of the birthday choice "Not recorded". */
export const NONE = '';

// A year that has 29 February, in which every day and month of birth exists (CL-JOU-17).
const LEAP_YEAR = 2024;
const MONTHS_IN_YEAR = 12;
const LONGEST_MONTH = 31;
const TWO_DIGITS = 2;

const twoDigits = (value: number): string => String(value).padStart(TWO_DIGITS, '0');

/** The value of the birthday choice for `birthday`: `MM-DD`, or "Not recorded" for none. */
export function birthdayValue(birthday: Birthday | null): string {
  return birthday === null ? NONE : `${twoDigits(birthday.month)}-${twoDigits(birthday.day)}`;
}

/** Whether `birthday` is a day that its month has in some year, 29 February included (CL-JOU-17). */
export function isPossibleBirthday(birthday: Birthday): boolean {
  return parseIsoDate(`${String(LEAP_YEAR)}-${birthdayValue(birthday)}`).ok;
}

/** Every day and month of birth, 1 January to 31 December, 29 February included (CL-JOU-16, CL-JOU-17). */
export const BIRTHDAYS: readonly Birthday[] = Array.from(
  { length: MONTHS_IN_YEAR * LONGEST_MONTH },
  (_, position) => ({
    month: Math.floor(position / LONGEST_MONTH) + 1,
    day: (position % LONGEST_MONTH) + 1,
  }),
).filter((birthday) => isPossibleBirthday(birthday));

/** Whether two birthdays are the same day and month, none being the same as none. */
export function isSameBirthday(left: Birthday | null, right: Birthday | null): boolean {
  return birthdayValue(left) === birthdayValue(right);
}

/**
 * What the form showed of the stored identity, which a save compares and sends back: the
 * version (CL-IHM-18), the birthday, which the preview compares, and the current team, to
 * which the chosen team is compared (CL-JOU-03).
 */
type ShownIdentity = Readonly<{
  version: number;
  birthday: Birthday | null;
  teamId: number | null;
}>;

/** The identity that the edit screen opens with, and the teams it offers. */
export type IdentityToEdit = Readonly<{
  playerId: string;
  displayName: string;
  variants: readonly NewNameVariant[];
  shown: ShownIdentity;
  /** The address of his player page. */
  playerPage: PlayerPage;
  /** "Without team", then the current teams. */
  teams: readonly SelectOption[];
}>;

/** The identity as it now stands, changed elsewhere since the form showed it (CL-IHM-18). */
export type CurrentIdentity = Readonly<{
  displayName: string;
  variants: readonly NewNameVariant[];
  birthday: Birthday | null;
  teamId: number | null;
}>;

/** What a birthday change would add and drop, for the birthday it was asked for (CL-JOU-16). */
export type BirthdayPreview = Readonly<{
  birthday: Birthday | null;
  counts: BirthdayChangePreview;
}>;

/**
 * The state of the identity form, which `useActionState` hands back to the action at each
 * submission: the player, what the form showed of him, the birthday last previewed and its
 * counts, then what the last submission answers: the errors of its fields or a message on
 * the whole, the identity as it now stands after a stale save, or a save that shares one of
 * his names with other followed players (JOU-09).
 */
export type IdentityFormState = Readonly<{
  playerId: string;
  shown: ShownIdentity;
  preview?: BirthdayPreview;
  errors?: FieldErrors;
  message?: string;
  current?: CurrentIdentity;
  saved?: Readonly<{ sharedNames: readonly SharedName[] }>;
}>;

/** The identity that the form sends: his name, his variants in entry order, his birthday and team. */
export type IdentityInput = Readonly<{
  displayName: string;
  variants: readonly NewNameVariant[];
  birthday: Birthday | null;
  teamId: number | null;
}>;

/** What the action reads of its state: the player and what the form showed of him. */
export type StateInput = Readonly<{
  playerId: string;
  shown: ShownIdentity;
  preview?: Readonly<{ birthday: Birthday | null }> | undefined;
}>;

// An identifier of `teams` or of a row version: an integer that a Postgres `integer` holds.
const MAX_INTEGER = 2_147_483_647;
const integer = z.number().int().min(0).max(MAX_INTEGER);
const birthday = z.object({ month: z.number().int(), day: z.number().int() }).nullable();

const stateInput = z.object({
  // Any identifier written as a uuid, which the `uuid` column of the players reads.
  playerId: z.guid(),
  shown: z.object({ version: integer, birthday, teamId: integer.nullable() }),
  preview: z.object({ birthday }).optional(),
});

// "Without team", or an identifier written in decimal without a leading zero.
const team = z.union([
  z.literal(NONE).transform(() => null),
  z
    .string()
    .regex(/^[1-9]\d{0,9}$/u)
    .transform(Number)
    .pipe(integer),
]);

// The month and the day of a birthday sent.
const BIRTHDAY_PARTS = 2;

// "Not recorded", or a day and month written `MM-DD`, whose day the save judges (CL-JOU-17).
const sentBirthday = z.union([
  z.literal(NONE).transform(() => null),
  z
    .string()
    .regex(/^(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])$/u)
    .transform((value) => {
      const [month = '', day = ''] = value.split('-', BIRTHDAY_PARTS);
      return { month: Number(month), day: Number(day) };
    }),
]);

const identityInput = z.object({
  displayName: z.string(),
  team,
  birthday: sentBirthday,
});

/**
 * What the action reads of the state that the form handed back: the player, written as a
 * uuid, and what the form showed of him; undefined for a state that no form holds.
 */
export function stateInputOf(state: unknown): StateInput | undefined {
  return stateInput.safeParse(state).data;
}

/**
 * The identity that the form sent (JOU-08, JOU-12, CL-JOU-16, CL-JOU-20): his name and his
 * variants as typed, which the save judges, a day and month of birth or none, never a year,
 * and a team or none; undefined for a form that no screen sends, with a field missing, a
 * file, an unknown kind, or a team or a birthday that the choices never offer.
 */
export function identityInputOf(formData: FormData): IdentityInput | undefined {
  const fields = identityInput.safeParse({
    displayName: formData.get(NAME_FIELD),
    team: formData.get(TEAM_FIELD),
    birthday: formData.get(BIRTHDAY_FIELD),
  });
  const variants = variantsOf(formData);
  if (variants === undefined || !fields.success) {
    return undefined;
  }
  const { displayName, team: teamId, birthday: sent } = fields.data;
  return { displayName, variants, birthday: sent, teamId };
}

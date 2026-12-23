import { z } from 'zod';

import type { FieldErrors } from '@/lib/ui';

// The names of the fields that the forms of the parameters screen send and that their
// Server Actions read: the key of the parameter, its value (the start of a time range), the
// end of a time range, and the version of the setting that the screen showed, which a save
// or a restore sends back (CL-IHM-18).
export const KEY_FIELD = 'key';
export const VALUE_FIELD = 'value';
export const END_FIELD = 'end';
export const VERSION_FIELD = 'version';

/**
 * A setting as it now stands, changed elsewhere since the screen showed it: its version,
 * which the next save sends, and its value written as the registry writes it, with its
 * unit, as the journal entry of that change does (CL-IHM-18, TRV-35).
 */
export type StandingSetting = Readonly<{ version: number; written: string }>;

/**
 * What a form of the parameters screen shows after a save or a restore: the error of its
 * value or a message on the whole form; that it went through; or the setting as it now
 * stands, changed elsewhere since the screen showed it (CL-IHM-18).
 */
export type SaveState = Readonly<{
  errors?: FieldErrors;
  message?: string;
  saved?: boolean;
  current?: StandingSetting;
}>;

/** The state of a form before its first submission. */
export const NOTHING_SENT: SaveState = {};

// A version that a screen can have shown: a count of saves, written in decimal without a
// leading zero, which the integer column of a setting's version holds up to 2^31 - 1.
const VERSION_DIGITS = /^(?:0|[1-9]\d{0,9})$/u;
const MAX_VERSION = 2_147_483_647;

// The fields that every form of the screen sends besides its value, which `valueFromForm`
// of the parameters alone judges (TRV-35, CL-TRV-16).
const parameterForm = z.object({
  [KEY_FIELD]: z.string(),
  [VERSION_FIELD]: z
    .string()
    .regex(VERSION_DIGITS)
    .transform(Number)
    .pipe(z.number().max(MAX_VERSION)),
});

/** The key and the version that a form of the parameters screen sent. */
export type ParameterForm = z.infer<typeof parameterForm>;

/**
 * The key and the version that a form of the parameters screen sent (CL-IHM-18): undefined
 * for a form that no screen sends, whose key is missing or a file, or whose version is not a
 * whole number from 0 to 2,147,483,647 written without a leading zero. Whether the key is a
 * parameter that this screen edits is the action's to judge, against the registry.
 */
export function parameterFormOf(formData: FormData): ParameterForm | undefined {
  return parameterForm.safeParse({
    [KEY_FIELD]: formData.get(KEY_FIELD),
    [VERSION_FIELD]: formData.get(VERSION_FIELD),
  }).data;
}

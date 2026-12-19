import { z } from 'zod';

import { ADDRESS_FIELD, VERSION_FIELD, ZONE_FIELD } from './form-fields';

// A version that a screen can have shown: a count of saves, written in decimal without a
// leading zero, which the integer column of a setting's version holds up to 2^31 - 1.
const VERSION_DIGITS = /^(?:0|[1-9]\d{0,9})$/u;
const MAX_VERSION = 2_147_483_647;

const version = z
  .string()
  .regex(VERSION_DIGITS)
  .transform(Number)
  .pipe(z.number().max(MAX_VERSION));

// The two forms of the display settings, as their Server Actions read them (module map
// section 1.5): the zone or the address as the owner sent it, and the version of the setting
// that the screen showed (CL-IHM-18).
const zoneInput = z.object({ [ZONE_FIELD]: z.string(), [VERSION_FIELD]: version });
const addressInput = z.object({ [ADDRESS_FIELD]: z.string(), [VERSION_FIELD]: version });

/** The zone form's input: the zone sent and the version shown. */
type ZoneInput = z.infer<typeof zoneInput>;

/** The address form's input: the address sent and the version shown. */
type AddressInput = z.infer<typeof addressInput>;

/** The first value of each of `names` in `formData`, null for a field it does not hold. */
const fieldsOf = (formData: FormData, names: readonly string[]) =>
  Object.fromEntries(names.map((name) => [name, formData.get(name)]));

/**
 * The input of the zone form (IHM-14, CL-IHM-18): its zone, a text that the action checks
 * against the time-zone database, and the version shown; undefined for a form that no
 * screen sends, whose field is missing or a file, or whose version is not a whole number
 * from 0 to 2,147,483,647 written without a leading zero.
 */
export function zoneInputOf(formData: FormData): ZoneInput | undefined {
  return zoneInput.safeParse(fieldsOf(formData, [ZONE_FIELD, VERSION_FIELD])).data;
}

/**
 * The input of the research tool address form (IHM-44, CL-IHM-18): its address, which the
 * parameters judge whole against their bounds (CL-TRV-16), and the version shown; undefined
 * for a form that no screen sends, as for the zone form.
 */
export function addressInputOf(formData: FormData): AddressInput | undefined {
  return addressInput.safeParse(fieldsOf(formData, [ADDRESS_FIELD, VERSION_FIELD])).data;
}

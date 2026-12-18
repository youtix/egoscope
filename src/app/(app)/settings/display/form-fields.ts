import type { FieldErrors } from '@/lib/ui';

// The names of the fields that the two forms of the display settings send and that their
// Server Actions read: the zone, the research tool address, and the version of the setting
// that the screen showed, which a save sends back (CL-IHM-18).
export const ZONE_FIELD = 'zone';
export const ADDRESS_FIELD = 'address';
export const VERSION_FIELD = 'version';

/** A setting of the display screen as it stands: its value and the version a save sends back (CL-IHM-18). */
export type ShownSetting = Readonly<{ value: string; version: number }>;

/**
 * What a form of the display settings shows after a save: the error of its field or a
 * message on the whole save; that it was saved; or the setting as it now stands, changed
 * elsewhere since the screen showed it, whose version the next save sends (CL-IHM-18).
 */
export type SaveState = Readonly<{
  errors?: FieldErrors;
  message?: string;
  saved?: boolean;
  current?: ShownSetting;
}>;

/** The state of a form before its first save. */
export const NOTHING_SENT: SaveState = {};

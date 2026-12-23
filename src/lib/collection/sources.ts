// The press sources that the owner manages (COL-01 to COL-08): the addition after a trial
// read (source-trial.ts) behind the attestation, and the edit, whose address change needs a
// new trial (COL-08, CL-COL-19), each journaled in the transaction of the change (TRV-41).
// Their activation and withdrawal are in source-activation.ts.
import 'server-only';

import { and, eq, ne, sql } from 'drizzle-orm';

import { pressSources, updateVersioned } from '@/lib/db';
import { record } from '@/lib/journal';
import { changedElsewhere, err, ok } from '@/lib/result';
import { now } from '@/lib/time';

import { feedUrlKey } from './item-forms';
import { checkedTrial, outletZoneOf } from './source-trial';

import type { Language } from './dating';
import type { AlreadyRegistered, InvalidTrial, Trial } from './source-trial';
import type { PressSourceRow } from './types';
import type { NoLongerExists, Transaction } from '@/lib/db';
import type { ChangedElsewhere, Result } from '@/lib/result';

// The bounds of a source's own silence period, as `press_sources` checks them (COL-42).
const MIN_SILENCE_DAYS = 1;
const MAX_SILENCE_DAYS = 30;
// A character other than white space of any kind, as the not-blank check of
// `press_sources.outlet_name` reads it: `trim` keeps the next line, U+0085 (COL-06).
const NOT_ONLY_WHITE_SPACE =
  /[^\t\n\v\f\r \u{85}\u{A0}\u{1680}\u{2000}-\u{200A}\u{2028}\u{2029}\u{202F}\u{205F}\u{3000}\u{FEFF}]/u;
// The character that no text column holds, refused in an outlet name rather than at its insert.
const NULL_CHARACTER = '\u{0}';
const LANGUAGES: readonly Language[] = ['en', 'fr'];
const SOURCE_FIELDS: readonly SourceField[] = [
  'outletName',
  'language',
  'outletTimeZone',
  'silencePeriodDays',
  'attestation',
];
// Serializes the registrations of an address, so that two at once never pass COL-07 both.
const ADDRESS_LOCK = 'egoscope.collection.feed-addresses';

/** A field of a source that the owner enters. */
export type SourceField =
  'outletName' | 'language' | 'outletTimeZone' | 'silencePeriodDays' | 'attestation';

/** The fields of a source entered wrong. */
export type InvalidFields = Readonly<{ kind: 'invalid_fields'; fields: readonly SourceField[] }>;

/** A change asked of a withdrawn source, which nothing changes any more (COL-10). */
export type SourceWithdrawn = Readonly<{ kind: 'withdrawn' }>;

/** A source as the owner adds it after its trial (variant A, step 3). */
export type NewSource = Readonly<{
  trial: unknown;
  outletName: string;
  language: string;
  outletTimeZone: string | null;
  attested: boolean;
}>;

/** Why a source is not added. */
export type AddRefusal = InvalidTrial | InvalidFields | AlreadyRegistered;

/**
 * The edit of a source (COL-08): its settings, the version the screen showed, and the
 * trial of a new address, or null to keep the address.
 */
export type SourceEdit = Readonly<{
  expectedVersion: number;
  outletName: string;
  language: string;
  outletTimeZone: string | null;
  silencePeriodDays: number | null;
  addressTrial: unknown;
}>;

/** Why a source keeps its version. */
export type VersionRefusal = ChangedElsewhere<PressSourceRow> | NoLongerExists | SourceWithdrawn;

/** Why an edit is not saved. */
export type EditRefusal = InvalidTrial | InvalidFields | AlreadyRegistered | VersionRefusal;

/** What the owner entered of a source's settings: an addition attests, an edit sets a silence period. */
type EnteredSettings = Readonly<{
  outletName: string;
  language: string;
  outletTimeZone: string | null;
  attested?: boolean;
  silencePeriodDays?: number | null;
}>;

/** The address columns of a source: its address, its comparison key and no proposed address. */
type AddressColumns = Readonly<{ feedUrl: string; feedUrlKey: string; proposedFeedUrl: null }>;

/** The columns that an edit writes: its settings, checked, and those of a new address. */
type EditedColumns = Settings &
  Readonly<{ silencePeriodDays: number | null }> &
  Partial<AddressColumns>;

/** The settings of a source, checked. */
type Settings = Readonly<{
  outletName: string;
  language: Language;
  outletTimeZone: string | null;
}>;

/** Whether `days` is a source's own silence period, or null for the default (COL-42). */
const isSilencePeriod = (days: number | null): boolean =>
  days === null ||
  (Number.isSafeInteger(days) && days >= MIN_SILENCE_DAYS && days <= MAX_SILENCE_DAYS);

/** The language `text` names, when a source may have it (COL-05). */
const languageOf = (text: string): Language | undefined =>
  LANGUAGES.find((language) => language === text);

/**
 * The settings the owner entered, checked: an outlet name without a null character, English
 * or French, a known outlet zone or none, the attestation of an addition, the silence period
 * of an edit.
 */
function checkedSettings(entered: EnteredSettings): Result<Settings, InvalidFields> {
  const outletName = entered.outletName.trim();
  const language = languageOf(entered.language);
  const zone = outletZoneOf(entered.outletTimeZone);
  const invalid: Readonly<Record<SourceField, boolean>> = {
    outletName: !NOT_ONLY_WHITE_SPACE.test(outletName) || outletName.includes(NULL_CHARACTER),
    language: language === undefined,
    outletTimeZone: zone === undefined,
    silencePeriodDays:
      entered.silencePeriodDays !== undefined && !isSilencePeriod(entered.silencePeriodDays),
    attestation: entered.attested === false,
  };
  const fields = SOURCE_FIELDS.filter((field) => invalid[field]);
  // No test tells the first two conditions apart: they only narrow types, `fields` holds both.
  return language === undefined || zone === undefined || fields.length > 0
    ? err({ kind: 'invalid_fields', fields })
    : ok({ outletName, language, outletTimeZone: zone });
}

/**
 * The active or deactivated source other than `exceptId` whose address has the comparison
 * key `key` (COL-07, CL-COL-18), after the lock that serializes registrations.
 */
async function registeredUnder(
  tx: Transaction,
  key: string,
  exceptId: number | null,
): Promise<AlreadyRegistered | null> {
  // No test tells this lock apart: PGlite serves one connection, so no two registrations overlap.
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${ADDRESS_LOCK}))`);
  const [source] = await tx
    .select({ id: pressSources.id, outletName: pressSources.outletName })
    .from(pressSources)
    .where(
      and(
        eq(pressSources.feedUrlKey, key),
        ne(pressSources.activationStatus, 'withdrawn'),
        exceptId === null ? undefined : ne(pressSources.id, exceptId),
      ),
    );
  return source === undefined ? null : { kind: 'already_registered', source };
}

/**
 * The columns of the address of `trial`, its comparison key and no proposed address
 * (CL-COL-18, CL-COL-19), when no active or deactivated source other than `exceptId`
 * holds it (COL-07).
 */
async function freeAddress(
  tx: Transaction,
  trial: Trial,
  exceptId: number | null,
): Promise<Result<AddressColumns, AlreadyRegistered>> {
  const key = feedUrlKey(trial.feedUrl);
  const registered = await registeredUnder(tx, key, exceptId);
  return registered === null
    ? ok({ feedUrl: trial.feedUrl, feedUrlKey: key, proposedFeedUrl: null })
    : err(registered);
}

/**
 * Adds a source after its trial, in the caller's transaction `tx` (variant A, step 4):
 * active and never read, at the address of the trial that the device passed back, checked
 * again (C-11), with its outlet name, its language, English or French, its outlet zone or
 * none, and the attestation that it is public sports press, kept with its instant
 * (COL-01, COL-03, COL-05). Nothing else of the trial is stored. An address whose
 * comparison key is already that of an active or deactivated source is refused, naming
 * it; a withdrawn source's address may be registered again (COL-07, COL-10, CL-COL-18).
 * Journaled as `press_source_added`.
 */
export async function addSource(
  tx: Transaction,
  input: NewSource,
): Promise<Result<PressSourceRow, AddRefusal>> {
  const settings = checkedSettings(input);
  if (!settings.ok) {
    return settings;
  }
  const trial = checkedTrial(input.trial);
  if (!trial.ok) {
    return trial;
  }
  const address = await freeAddress(tx, trial.value, null);
  if (!address.ok) {
    return address;
  }
  const at = new Date(now());
  const [source] = await tx
    .insert(pressSources)
    .values({
      ...settings.value,
      ...address.value,
      publicSportsPressAttestedAt: at,
      healthStatusChangedAt: at,
    })
    .returning();
  if (source === undefined) {
    throw new Error('The insert of a press source returned no row.');
  }
  await record(tx, { messageKey: 'press_source_added', pressSourceId: source.id });
  return ok(source);
}

/** The source `sourceId`, locked for the change, or why it cannot change (COL-10, CL-IHM-19). */
export async function lockedSource(
  tx: Transaction,
  sourceId: number,
): Promise<Result<PressSourceRow, NoLongerExists | SourceWithdrawn>> {
  const [source] = await tx
    .select()
    .from(pressSources)
    .where(eq(pressSources.id, sourceId))
    // No test tells this lock apart: PGlite serves one connection, so no two changes overlap.
    .for('update');
  if (source === undefined) {
    return err({ kind: 'no_longer_exists' });
  }
  return source.activationStatus === 'withdrawn' ? err({ kind: 'withdrawn' }) : ok(source);
}

/**
 * The columns that `edit` of the source `sourceId`, locked for it, writes: its settings,
 * checked, and the address of its trial when no other source holds it; or the first of
 * these that is refused (COL-07, COL-08).
 */
async function editedColumns(
  tx: Transaction,
  sourceId: number,
  edit: SourceEdit,
): Promise<Result<EditedColumns, InvalidFields | InvalidTrial | AlreadyRegistered>> {
  const settings = checkedSettings(edit);
  if (!settings.ok) {
    return settings;
  }
  const trial = edit.addressTrial === null ? null : checkedTrial(edit.addressTrial);
  if (trial !== null && !trial.ok) {
    return trial;
  }
  const address = trial === null ? ok(null) : await freeAddress(tx, trial.value, sourceId);
  return address.ok
    ? ok({ ...settings.value, silencePeriodDays: edit.silencePeriodDays, ...address.value })
    : address;
}

/**
 * Edits a source in the caller's transaction `tx` (COL-08): its outlet name, language,
 * outlet zone and own silence period, null for the default. A new address comes only with
 * the successful trial of that address that the device passed back, and is refused when it
 * is that of another active or deactivated source (COL-07); it clears the address that a
 * permanent redirect proposed (CL-COL-19). The articles already collected are untouched.
 * It judges, in this order, a source gone or withdrawn, which is not edited (COL-10); then a
 * version older than the stored one, `changed_elsewhere` with the source as it stands;
 * then the settings, the trial and the new address (CL-IHM-18, CL-IHM-34). Journaled as
 * `press_source_edited`.
 */
export async function editSource(
  tx: Transaction,
  sourceId: number,
  edit: SourceEdit,
): Promise<Result<PressSourceRow, EditRefusal>> {
  const locked = await lockedSource(tx, sourceId);
  if (!locked.ok) {
    return locked;
  }
  if (locked.value.rowVersion !== edit.expectedVersion) {
    return err(changedElsewhere(locked.value));
  }
  const columns = await editedColumns(tx, sourceId, edit);
  if (!columns.ok) {
    return columns;
  }
  const saved = await updateVersioned(tx, pressSources, {
    where: eq(pressSources.id, sourceId),
    expectedVersion: edit.expectedVersion,
    set: columns.value,
  });
  // Always a save, so no test tells this check or the version above from `true` and
  // `locked.value.rowVersion`: the version was compared on the row locked for the edit.
  if (saved.ok) {
    await record(tx, { messageKey: 'press_source_edited', pressSourceId: sourceId });
  }
  return saved;
}

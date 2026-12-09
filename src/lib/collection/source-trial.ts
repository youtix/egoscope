// The trial read of a press source (variant A, step 2, COL-02, COL-04): one anonymous read
// that stores nothing, and its preview, recomputed for an outlet zone from the items that
// the device passes back (CL-COL-10, C-11); and the sentences that refuse a trial or an
// address already registered (COL-07).
import 'server-only';

import { z } from 'zod';

import { pressFeeds } from '@/lib/press-feeds';
import { withQuota } from '@/lib/quotas';
import { err, ok } from '@/lib/result';
import { canonicalTimeZone, now, parseTimestamp, toEpochMs } from '@/lib/time';
import { sentence } from '@/lib/wording';

import { retainedInstant } from './dating';

import type { RetainedInstant } from './dating';
import type { Database } from '@/lib/db';
import type { Feed, FeedItem, PressFeeds, PressFeedsError } from '@/lib/press-feeds';
import type { Result } from '@/lib/result';
import type { EpochMs, ParsedTimestamp } from '@/lib/time';

// The time a trial read may take while the owner waits for its preview.
const TRIAL_DEADLINE_MS = 20_000;
// The bounds of what a trial hands to the device and takes back (C-11): its items, in the
// feed's order, each title's length, a date written as text, a language tag, an address.
const TRIAL_MAX_ITEMS = 200;
const TITLE_MAX_LENGTH = 500;
const DATE_TEXT_MAX_LENGTH = 40;
const LANGUAGE_TAG_MAX_LENGTH = 35;
const FEED_URL_MAX_LENGTH = 2048;
// The latest instant a `Date` holds, the bound of a trial's instant.
const MAX_EPOCH_MS = 8.64e15;
// The items whose titles the preview lists, the first ones of the feed (variant A, step 2).
const PREVIEW_ITEM_COUNT = 10;
// The start of a public feed's address, as `press_sources` checks it (COL-02).
const WEB_ADDRESS = /^https?:\/\//u;
// The scheme of a web address in any case, which a trial writes in lower case (COL-02).
const WEB_SCHEME = /^https?:/iu;
// The character that a Postgres text cannot hold.
const NULL_CHARACTER = '\u{0}';

/** A feed item as a trial keeps it: its title and the date that dates it (COL-19), as text. */
export type TrialItem = Readonly<{ title: string | null; date: string | null }>;

/**
 * What a trial read hands to the device and the device passes back, never stored
 * (CL-COL-10, C-11): the address read, the instant of the read, which stands for the
 * first collection, the language the feed declares and its first items.
 */
export type Trial = Readonly<{
  feedUrl: string;
  readAt: EpochMs;
  declaredLanguage: string | null;
  items: readonly TrialItem[];
}>;

/** A title of the preview with its publication instant as a run would retain it (COL-19 to COL-22). */
export type PreviewItem = Readonly<{
  title: string | null;
  retainedAt: EpochMs;
  precision: RetainedInstant['precision'];
}>;

/**
 * The preview of a trial (variant A, step 2): its number of items, the first titles with
 * their retained instants, the declared language, the items dated exactly, and whether the
 * imprecise-dating warning of COL-04 shows.
 */
export type TrialPreview = Readonly<{
  itemCount: number;
  declaredLanguage: string | null;
  items: readonly PreviewItem[];
  exactlyDatedCount: number;
  impreciseDating: boolean;
}>;

/** A successful trial read: the trial for the device, and its preview without an outlet zone. */
export type TrialRead = Readonly<{ trial: Trial; preview: TrialPreview }>;

/**
 * Why a trial read refuses a feed (COL-02, COL-04): an address that is no web address;
 * feeds not configured on this deployment; a failed read, by its reason, an address that
 * carries a user name or a password being `requires_identification`; no dated item.
 */
export type TrialRefusal =
  | Readonly<{ kind: 'not_a_web_address' }>
  | Readonly<{ kind: 'not_configured' }>
  | Readonly<{ kind: 'undated' }>
  | PressFeedsError;

/** A trial that the device passed back and that is not one a trial read gives (C-11). */
export type InvalidTrial = Readonly<{ kind: 'invalid_trial' }>;

/** An outlet zone that the time-zone database does not know. */
export type UnknownZone = Readonly<{ kind: 'invalid_fields'; fields: readonly ['outletTimeZone'] }>;

/** An address already registered for an active or deactivated source, which it names (COL-07). */
export type AlreadyRegistered = Readonly<{
  kind: 'already_registered';
  source: Readonly<{ id: number; outletName: string }>;
}>;

const UNKNOWN_ZONE: UnknownZone = { kind: 'invalid_fields', fields: ['outletTimeZone'] };

/** A date as a trial writes it: an instant in UTC, a date, or a wall time without offset. */
function dateText(timestamp: ParsedTimestamp): string {
  switch (timestamp.kind) {
    case 'instant': {
      return new Date(timestamp.at).toISOString();
    }
    case 'date': {
      return timestamp.on;
    }
    case 'no_offset': {
      return `${timestamp.on}T${timestamp.time}`;
    }
  }
}

/** The timestamp a trial's date writes, or null for a text that is none. */
function timestampOf(text: string): ParsedTimestamp | null {
  const parsed = parseTimestamp(text);
  return parsed.ok ? parsed.timestamp : null;
}

/**
 * Whether `text` is an http or https address of bounded length (COL-02), without a null
 * character, which an address can parse with but a stored text cannot hold.
 */
function isWebAddress(text: string): boolean {
  return (
    text.length <= FEED_URL_MAX_LENGTH &&
    WEB_ADDRESS.test(text) &&
    !text.includes(NULL_CHARACTER) &&
    URL.canParse(text)
  );
}

/** Whether the address names a user or a password, which a read would send (DSN-02). */
function hasCredential(text: string): boolean {
  const url = URL.parse(text);
  // No test tells `url !== null` apart: both callers first check that the address parses.
  return url !== null && (url.username !== '' || url.password !== '');
}

/** `text` cut to `length` UTF-16 units, a pair cut in half made well formed. */
const cut = (text: string, length: number): string => text.slice(0, length).toWellFormed();

/** A feed item as a trial keeps it. */
function trialItem(item: FeedItem): TrialItem {
  const timestamp = item.publishedAt ?? item.updatedAt;
  return {
    title: item.title === null ? null : cut(item.title, TITLE_MAX_LENGTH),
    date: timestamp === null ? null : dateText(timestamp),
  };
}

const dateSchema = z
  .string()
  .max(DATE_TEXT_MAX_LENGTH)
  .refine((text) => timestampOf(text) !== null);

const itemSchema = z.object({
  title: z.string().max(TITLE_MAX_LENGTH).nullable(),
  date: dateSchema.nullable(),
});

const trialSchema = z
  .object({
    feedUrl: z.string().refine((text) => isWebAddress(text) && !hasCredential(text)),
    readAt: z.number().int().min(0).max(MAX_EPOCH_MS),
    declaredLanguage: z.string().max(LANGUAGE_TAG_MAX_LENGTH).nullable(),
    items: z.array(itemSchema).max(TRIAL_MAX_ITEMS),
  })
  .refine((trial) => trial.items.some((item) => item.date !== null));

/**
 * The trial that the device passed back, when a successful trial read could have given it
 * (COL-02, COL-04, C-11): a public web address, an instant, a bounded language tag, at most
 * the items a trial keeps, each title and date within its bound and at least one item dated.
 */
export function checkedTrial(value: unknown): Result<Trial, InvalidTrial> {
  const parsed = trialSchema.safeParse(value);
  return parsed.success
    ? ok({ ...parsed.data, readAt: toEpochMs(parsed.data.readAt) })
    : err({ kind: 'invalid_trial' });
}

/**
 * The outlet zone the owner entered, spelled as the time-zone database does, null for
 * none, or undefined when the database knows no such zone (COL-20).
 */
export function outletZoneOf(text: string | null): string | null | undefined {
  const zone = text === null ? null : canonicalTimeZone(text);
  return zone === null || zone.ok ? (zone?.zone ?? null) : undefined;
}

/**
 * Whether a date leaves its items imprecisely dated (COL-04): a date without a time, or a
 * time without an offset while no outlet zone is entered.
 */
const isImprecise = (timestamp: ParsedTimestamp, outletZone: string | null): boolean =>
  timestamp.kind === 'date' || (timestamp.kind === 'no_offset' && outletZone === null);

/** The preview of `trial` in the outlet zone `outletZone`, or without one (CL-COL-10). */
function previewOf(trial: Trial, outletZone: string | null): TrialPreview {
  const dated = trial.items.map((item) => {
    const timestamp = item.date === null ? null : timestampOf(item.date);
    const retained = retainedInstant(
      { publishedAt: timestamp, updatedAt: null },
      outletZone,
      trial.readAt,
    );
    return { title: item.title, timestamp, retained };
  });
  return {
    itemCount: trial.items.length,
    declaredLanguage: trial.declaredLanguage,
    items: dated.slice(0, PREVIEW_ITEM_COUNT).map(({ title, retained }) => ({
      title,
      retainedAt: retained.at,
      precision: retained.precision,
    })),
    exactlyDatedCount: dated.filter(({ retained }) => retained.precision === 'exact').length,
    impreciseDating: dated.some(
      ({ timestamp }) => timestamp !== null && isImprecise(timestamp, outletZone),
    ),
  };
}

/** The trial of a feed that the read gave, or `undated` when no item has a date (COL-04, CA-COL-02). */
function trialOf(feedUrl: string, feed: Feed): Result<TrialRead, TrialRefusal> {
  const trial: Trial = {
    feedUrl,
    readAt: now(),
    declaredLanguage:
      feed.language === null ? null : cut(feed.language.trim(), LANGUAGE_TAG_MAX_LENGTH),
    items: feed.items.slice(0, TRIAL_MAX_ITEMS).map((item) => trialItem(item)),
  };
  return trial.items.some((item) => item.date !== null)
    ? ok({ trial, preview: previewOf(trial, null) })
    : err({ kind: 'undated' });
}

/**
 * The feed at `address`, read once without a known version through the quota guard of
 * the press feeds, which counts the read and never defers it (TRV-03, C-10), or the reason
 * the read failed (COL-02).
 */
async function readOnce(
  db: Database,
  feeds: PressFeeds,
  address: string,
): Promise<Result<Feed, PressFeedsError>> {
  const context = {
    deadline: toEpochMs(now() + TRIAL_DEADLINE_MS),
    signal: new AbortController().signal,
  };
  const guarded = await withQuota(
    db,
    { service: 'pressFeeds', estimate: { requests: 1 }, priority: true },
    async () => feeds.readFeed(context, { url: address, knownVersion: null }),
  );
  if (!guarded.ok) {
    throw new Error('The quota guard deferred a read of the press feeds, which it never defers.');
  }
  const outcome = guarded.value;
  if (!outcome.ok) {
    return err(outcome.error);
  }
  if (outcome.value.kind === 'not_modified') {
    throw new Error('A read without a known version answered "not modified".');
  }
  return ok(outcome.value.feed);
}

/**
 * Reads the feed at `feedUrl` once, anonymously, through the press feeds guarded by
 * `quotas.withQuota` (counted, never deferred), and stores nothing (variant A, step 2,
 * COL-02, DSN-02): the trial for the device and its preview without an outlet zone, the
 * instant of the read standing for the first collection. An address that is not http or
 * https, its scheme read in any case and written in lower case, is refused; one that carries
 * a user name or a password, like a feed that requires identification, is refused before
 * any read, so that no credential is ever sent; a failed read is refused with its reason,
 * and a feed whose items carry no publication or update date is refused (COL-04, CA-COL-01,
 * CA-COL-02). Only the first items are kept, their titles cut to a bounded length (C-11).
 */
export async function trialRead(
  db: Database,
  feedUrl: string,
): Promise<Result<TrialRead, TrialRefusal>> {
  const address = feedUrl.trim().replace(WEB_SCHEME, (scheme) => scheme.toLowerCase());
  if (!isWebAddress(address)) {
    return err({ kind: 'not_a_web_address' });
  }
  if (hasCredential(address)) {
    return err({ kind: 'requires_identification' });
  }
  const access = pressFeeds();
  if (!access.ok) {
    return err(access.error);
  }
  const read = await readOnce(db, access.feeds, address);
  return read.ok ? trialOf(address, read.value) : read;
}

/**
 * The preview of a trial that the device passed back, recomputed for the outlet zone the
 * owner entered, or without one for null, without reading the feed again: the retained
 * instants, their precisions, the exactly dated items and the imprecise-dating warning
 * (CL-COL-10, COL-04, CA-COL-03). A trial that no trial read could have given, or an unknown
 * zone, is refused.
 */
export function previewTrial(
  trial: unknown,
  outletZone: string | null,
): Result<TrialPreview, InvalidTrial | UnknownZone> {
  const checked = checkedTrial(trial);
  if (!checked.ok) {
    return checked;
  }
  const zone = outletZoneOf(outletZone);
  return zone === undefined ? err(UNKNOWN_ZONE) : ok(previewOf(checked.value, zone));
}

/**
 * The sentence that tells the owner why a trial or an address is refused (COL-02, COL-04,
 * COL-07, CA-COL-01, CA-COL-04), for the screens that add and edit a source.
 */
export function sourceRefusalMessage(refusal: TrialRefusal | AlreadyRegistered): string {
  switch (refusal.kind) {
    case 'not_a_web_address': {
      return sentence('collection.trialNotAWebAddress');
    }
    case 'not_configured': {
      return sentence('collection.trialNotConfigured');
    }
    case 'undated': {
      return sentence('collection.trialUndated');
    }
    case 'requires_identification': {
      return sentence('collection.trialRequiresIdentification');
    }
    case 'unreachable': {
      return sentence('collection.trialUnreachable');
    }
    case 'http_error': {
      return sentence('collection.trialHttpError', { status: String(refusal.status) });
    }
    case 'not_a_feed': {
      return sentence('collection.trialNotAFeed');
    }
    case 'unreadable': {
      return sentence('collection.trialUnreadable');
    }
    case 'already_registered': {
      return sentence('collection.addressAlreadyRegistered', {
        outlet: refusal.source.outletName,
      });
    }
  }
}

'use server';

import { redirect } from 'next/navigation';
import { z } from 'zod';

import { requireSession } from '@/lib/auth';
import { getDb } from '@/lib/db';
import { correctHistorical } from '@/lib/imports';
import { logger } from '@/lib/log';
import { paths } from '@/lib/navigation';
import { getParam } from '@/lib/params';
import { toActionState } from '@/lib/result';
import { sentence } from '@/lib/wording';

import {
  eventIdOf,
  FIELDS,
  GAME_STAKES,
  INJURY_RETURNS,
  RESEARCH_CONFIDENCES,
  SOURCE_LINK_FIELD,
  sourceField,
} from './historical-edit-fields';
import { refusalMessage } from './historical-edit-messages';
import { currentVersion, shownPublicDate } from './historical-edit-queries';

import type { DateFields, EditState } from './historical-edit-fields';
import type { Refusal } from './historical-edit-messages';
import type { ReadyError, SessionRefusal } from '@/lib/auth';
import type { Database } from '@/lib/db';
import type { Corrected, EventRow } from '@/lib/events';
import type {
  HistoricalCorrection,
  HistoricalCorrectionRefusal,
  TypedDate,
  TypedSource,
} from '@/lib/imports';
import type { Result } from '@/lib/result';
import type { Route } from 'next';

// The context indications, which every correction form posts (DSN-07, CL-IHM-21).
const CONTEXT = z.object({
  [FIELDS.injuryReturn]: z.enum(INJURY_RETURNS),
  [FIELDS.gameStakes]: z.enum(GAME_STAKES),
});

// The other fields of a historical event, which only its form posts (IMP-32, CL-IMP-31).
const HISTORICAL = z.object({
  [FIELDS.eventType]: z.string(),
  [FIELDS.publicDate]: z.string(),
  [FIELDS.publicTime]: z.string(),
  [FIELDS.publicZone]: z.string(),
  [FIELDS.description]: z.string(),
  [FIELDS.researchConfidence]: z.enum(RESEARCH_CONFIDENCES),
  [FIELDS.unverifiedNote]: z.string(),
});

// A source row of a historical event: its link, outlet, title and publication date.
const SOURCE = z.object({
  url: z.string(),
  outlet: z.string(),
  title: z.string(),
  date: z.string(),
  time: z.string(),
  zone: z.string(),
});
const SOURCE_PARTS = ['url', 'outlet', 'title', 'date', 'time', 'zone'] as const;

/** The posted value of each field of `names`, for the schema to check. */
function postedValues(formData: FormData, names: readonly string[]): Record<string, unknown> {
  return Object.fromEntries(names.map((name) => [name, formData.get(name)]));
}

/** A text the owner left blank, none; otherwise as typed. */
function blankToNull(text: string): string | null {
  return text.trim() === '' ? null : text;
}

/** A short text the owner left blank, none; otherwise without its outer spaces. */
function trimmedOrNull(text: string): string | null {
  const trimmed = text.trim();
  return trimmed === '' ? null : trimmed;
}

/**
 * A date as the owner typed it (CL-IMP-31): a time, 00:00 included, only when one is
 * typed, read in the zone typed, or in the owner's zone when the zone is left empty.
 */
function typedDate(on: string, time: string, zone: string): TypedDate {
  return { on, time: trimmedOrNull(time), timeZone: trimmedOrNull(zone) };
}

/** The source rows of the form, in its order, each with the key of its fields. */
function postedSources(formData: FormData): readonly (readonly [number, TypedSource])[] {
  const keys = [...formData.keys()]
    .map((name) => SOURCE_LINK_FIELD.exec(name)?.groups?.['key'])
    .filter((key) => key !== undefined)
    .map(Number);
  return keys.map((key) => {
    const posted = Object.fromEntries(
      SOURCE_PARTS.map((part) => [part, formData.get(sourceField(key, part))]),
    );
    const source = SOURCE.parse(posted);
    return [
      key,
      {
        url: source.url,
        outlet: blankToNull(source.outlet),
        title: blankToNull(source.title),
        publication: typedDate(source.date, source.time, source.zone),
      },
    ];
  });
}

/** The correction that the form posts, and the keys of its source rows in order. */
function postedCorrection(
  formData: FormData,
  expectedVersion: number,
): Readonly<{ correction: HistoricalCorrection; sourceKeys: readonly number[] }> {
  const context = CONTEXT.parse(postedValues(formData, Object.keys(CONTEXT.shape)));
  if (!formData.has(FIELDS.eventType)) {
    return { correction: { expectedVersion, ...context }, sourceKeys: [] };
  }
  const fields = HISTORICAL.parse(postedValues(formData, Object.keys(HISTORICAL.shape)));
  const sources = postedSources(formData);
  return {
    correction: {
      expectedVersion,
      ...context,
      eventTypeId: fields.eventType,
      publicDate: typedDate(fields.publicDate, fields.publicTime, fields.publicZone),
      description: fields.description,
      sources: sources.map(([, source]) => source),
      researchConfidence: fields.researchConfidence,
      unverifiedNote: blankToNull(fields.unverifiedNote),
    },
    sourceKeys: sources.map(([key]) => key),
  };
}

/**
 * A device without an open session goes to the login page, or to the "Choose your
 * password" screen (TRV-58, TRV-57); a server that cannot check sessions is a deployment
 * fault, which the error screen shows.
 */
function refusedSession(refusal: ReadyError | SessionRefusal): never {
  if (refusal.kind === 'log-in' || refusal.kind === 'choose-password') {
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- auth writes the target, a login or choose-password address with its query, as a string, which typed routes cannot check, as guardScreen does
    redirect(refusal.redirect as Route);
  }
  throw new Error(`The server cannot check sessions: ${refusal.kind}.`);
}

/** A correction that the form cannot send now, with the version it showed. */
function failed(message: string, version: number): EditState {
  return { status: 'failed', message, fieldErrors: {}, version };
}

/** The event that a save concerns, and the version that the screen showed of it. */
type Target = Readonly<{ db: Database; eventId: number; version: number }>;

/** The correction as posted, and the keys of its source rows in the order of the form. */
type Posted = ReturnType<typeof postedCorrection>;

/**
 * What the form shows of a refused correction (IMP-32, CL-IHM-18): the current version
 * of an event changed elsewhere, read again since the refusal holds no source, with the
 * version that the next save carries; otherwise the messages of the refusal.
 */
async function refusedState(
  { db, eventId, version }: Target,
  result: Result<Corrected, HistoricalCorrectionRefusal>,
  posted: Posted,
): Promise<EditState> {
  const maxSourceLeadDays = await getParam(db, 'imports.maxSourceLeadDays');
  const state = toActionState<Corrected, Refusal, EventRow>(result, {
    succeeded: sentence('imports.correctionSaved'),
    changedElsewhere: sentence('interface.changedElsewhereMessage'),
    failed: (refusal) => refusalMessage(refusal, { ...posted, maxSourceLeadDays }),
  });
  if (state.status !== 'changed_elsewhere') {
    return { ...state, version };
  }
  const current = await currentVersion(db, eventId);
  return current === null
    ? failed(sentence('interface.itemNoLongerExists'), version)
    : {
        status: 'changed_elsewhere',
        message: state.message,
        current: current.facts,
        version: current.version,
      };
}

/** Whether a typed date is the one that the form showed, as the owner left it. */
function isShown(typed: TypedDate, shown: DateFields): boolean {
  return (
    typed.on === shown.on &&
    (typed.time ?? '') === shown.time &&
    (typed.timeZone ?? '') === shown.zone
  );
}

/**
 * The correction without its public date when the owner left that date as the form shows
 * it (IMP-32, CL-IMP-31): a field left out keeps its stored value, its offset included,
 * which the form cannot always name.
 */
function leftAsShown(
  correction: HistoricalCorrection,
  shown: DateFields | null,
): HistoricalCorrection {
  const { publicDate, ...rest } = correction;
  return publicDate !== undefined && shown !== null && isShown(publicDate, shown)
    ? rest
    : correction;
}

/**
 * Saves the posted correction in one transaction, and opens the event page once it is
 * committed; a refused one answers what the form shows.
 */
async function save(target: Target, formData: FormData): Promise<EditState> {
  const posted = postedCorrection(formData, target.version);
  const result = await target.db.transaction(async (tx) => {
    const shown = await shownPublicDate(tx, target.eventId);
    return correctHistorical(tx, target.eventId, leftAsShown(posted.correction, shown));
  });
  if (result.ok) {
    redirect(paths.event(target.eventId));
  }
  return refusedState(target, result, posted);
}

/**
 * Saves the correction that the form of event `eventId` posts (IMP-32, CL-IMP-31,
 * CL-IMP-37, ADR 0015, CL-IHM-18), once the session is checked, through
 * `imports.correctHistorical` in one transaction, with the version that the screen
 * showed: a saved correction opens the event page once it is committed; a refused one
 * answers its messages, or the current version of an event changed elsewhere, while the
 * form keeps the owner's input.
 */
export async function correctEventAction(
  eventId: number,
  previous: EditState,
  formData: FormData,
): Promise<EditState> {
  const session = await requireSession(paths.correctEvent(eventId));
  if (!session.ok) {
    refusedSession(session.error);
  }
  const id = eventIdOf(String(eventId));
  if (id === null) {
    return failed(sentence('interface.itemNoLongerExists'), previous.version);
  }
  const database = await getDb();
  if (!database.ok) {
    logger.error('An event correction could not be saved.', { cause: database.error.kind });
    return failed(sentence('imports.correctionUnavailable'), previous.version);
  }
  return save({ db: database.db, eventId: id, version: previous.version }, formData);
}

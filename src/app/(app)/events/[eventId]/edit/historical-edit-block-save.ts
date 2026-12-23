import { redirect } from 'next/navigation';
import { z } from 'zod';

import { correctHistorical } from '@/lib/imports';
import { paths } from '@/lib/navigation';
import { getParam } from '@/lib/params';
import { toActionState } from '@/lib/result';
import { requestRun } from '@/lib/scheduler';
import { registry } from '@/lib/tasks';
import { canonicalTimeZone } from '@/lib/time';
import { sentence } from '@/lib/wording';

import {
  FIELDS,
  GAME_STAKES,
  INJURY_RETURNS,
  RESEARCH_CONFIDENCES,
  SOURCE_LINK_FIELD,
  sourceField,
} from './historical-edit-fields';
import { refusalMessage } from './historical-edit-messages';
import { currentVersion, shownDates } from './historical-edit-queries';
import { leftAsShown } from './historical-edit-shown';

import type { EditState } from './historical-edit-fields';
import type { Refusal } from './historical-edit-messages';
import type { Database, Transaction } from '@/lib/db';
import type { Corrected, EventRow } from '@/lib/events';
import type {
  HistoricalCorrection,
  HistoricalCorrectionRefusal,
  TypedDate,
  TypedSource,
} from '@/lib/imports';
import type { Result } from '@/lib/result';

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
 * typed, read in the zone typed, or with no zone when the zone is left empty, which
 * `inShownZone` reads in the zone that the form was shown in.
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
 * The correction with every typed date that names no zone read in `zone`, the owner's zone
 * that the form was shown in and told him times are read in (CL-IMP-31, CL-IHM-04), never
 * a zone that the owner adopted meanwhile (CL-IHM-05).
 */
function inShownZone(correction: HistoricalCorrection, zone: string): HistoricalCorrection {
  const inZone = (date: TypedDate): TypedDate => ({ ...date, timeZone: date.timeZone ?? zone });
  const { publicDate, sources, ...rest } = correction;
  return {
    ...rest,
    ...(publicDate !== undefined && { publicDate: inZone(publicDate) }),
    ...(sources !== undefined && {
      sources: sources.map((source) => ({ ...source, publication: inZone(source.publication) })),
    }),
  };
}

/**
 * The zone that the form was shown in, which its page bound to the action; one that names no
 * zone of the database, which only a forged request posts, is the owner's zone in force.
 */
async function shownZone(tx: Transaction, zone: string): Promise<string> {
  const checked = canonicalTimeZone(zone);
  return checked.ok ? checked.zone : getParam(tx, 'display.timeZone');
}

/** A correction that the form cannot send now, with the version it showed. */
export function failed(message: string, version: number): EditState {
  return { status: 'failed', message, fieldErrors: {}, version };
}

/**
 * The event that a save concerns, the version that the screen showed of it, and the owner's
 * zone that the screen showed its dates in (CL-IHM-04).
 */
export type Target = Readonly<{ db: Database; eventId: number; version: number; zone: string }>;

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

/**
 * Saves the posted correction in one transaction (IMP-32, CL-IMP-31, CL-IMP-37), its dates
 * read in the zone that the form was shown in (CL-IHM-04), then, once it is committed,
 * starts the recalculation that it recorded (CL-SEN-16) and opens the event page; a save
 * that changed nothing recorded none and requests no run, nor does a refused one, which
 * answers what the form shows.
 */
export async function save(target: Target, formData: FormData): Promise<EditState> {
  const posted = postedCorrection(formData, target.version);
  const result = await target.db.transaction(async (tx) => {
    const zone = await shownZone(tx, target.zone);
    const shown = await shownDates(tx, target.eventId, zone);
    const correction = inShownZone(leftAsShown(posted.correction, shown), zone);
    return correctHistorical(tx, target.eventId, correction);
  });
  if (result.ok) {
    if (result.value.changed.length > 0) {
      await requestRun(target.db, registry(), 'recalculation');
    }
    redirect(paths.event(target.eventId));
  }
  return refusedState(target, result, posted);
}

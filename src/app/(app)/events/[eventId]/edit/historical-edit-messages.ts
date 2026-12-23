// The messages of a refused correction of an event (IMP-32, CL-IMP-37, coordinator
// decision B-1 of 2 December): what is wrong in the import's own words, `eventMessage`'s
// problem, followed by the fix of the correction, beside the field it concerns; the
// field errors of `events`; and why a correction cannot be saved at all.
import { eventMessage, readDate } from '@/lib/ai-exchange';
import { formatCount, sentence } from '@/lib/wording';

import { FIELDS, sourceField } from './historical-edit-fields';

import type { SourcePart } from './historical-edit-fields';
import type {
  EventProblem,
  ImportIgnoreReason,
  ImportRefusal,
  ResearchEvent,
  SourceDropCause,
  TextRuleBreach,
} from '@/lib/ai-exchange';
import type { CorrectionFieldErrors, EventRow, TextProblem } from '@/lib/events';
import type {
  CorrectionProblem,
  HistoricalCorrection,
  HistoricalCorrectionRefusal,
  TypedDate,
} from '@/lib/imports';
import type { ChangedElsewhere, FailureMessage, FieldErrors } from '@/lib/result';

/** Every refusal of a correction but the one of a stale version, which the notice of CL-IHM-18 shows. */
export type Refusal = Exclude<HistoricalCorrectionRefusal, ChangedElsewhere<EventRow>>;

/**
 * What the messages read beside the refusal: the correction as sent, the keys of its
 * source rows in the order of the form, and `imports.maxSourceLeadDays` (IMP-14).
 */
export type MessageInputs = Readonly<{
  correction: HistoricalCorrection;
  sourceKeys: readonly number[];
  maxSourceLeadDays: number;
}>;

/** Where a problem shows, the field it concerns or the summary alone, and its fix. */
type Located = Readonly<{ field: string | undefined; fix: string }>;

/** The message of a problem, and the field it concerns or none for the summary alone. */
type ProblemMessage = Readonly<{ field: string | undefined; text: string }>;

const TYPE: Located = { field: FIELDS.eventType, fix: sentence('imports.correctionFixType') };
const PUBLIC_DATE: Located = {
  field: FIELDS.publicDate,
  fix: sentence('imports.correctionFixPublicDate'),
};
const DESCRIPTION: Located = {
  field: FIELDS.description,
  fix: sentence('imports.correctionFixDescription'),
};
const NO_SOURCE: Located = { field: undefined, fix: sentence('imports.correctionFixSources') };

/** The source at the 1-based `position` of the correction, at its field `part`. */
function sourceAt(position: number, part: SourcePart, inputs: MessageInputs): Located {
  const key = inputs.sourceKeys[position - 1];
  return {
    field: key === undefined ? undefined : sourceField(key, part),
    fix: sentence('imports.correctionFixSource', { n: formatCount(position) }),
  };
}

// The refusals and reasons to ignore an event of the import's checks that concern the type,
// the public date and the description; any other but a source's concerns the sources as a
// whole (IMP-11 to IMP-14, CL-IMP-29, CL-IMP-31).
const TYPE_REASONS: ReadonlySet<string> = new Set([
  'type_missing',
  'type_unknown',
  'type_not_validated',
  'type_not_requested',
  'calendar_derived_type',
  'split_type_ignored',
]);
const PUBLIC_DATE_REASONS: ReadonlySet<string> = new Set([
  'public_date_missing',
  'public_date_malformed',
  'public_date_nonexistent',
  'outside_requested_period',
  'before_first_nba_game',
]);
const DESCRIPTION_REASONS: ReadonlySet<string> = new Set([
  'description_missing',
  'description_too_long',
  'description_quotation_mark',
]);

// The causes for which the import drops a source that concern its publication date, shown
// beside that date; any other concerns its link (IMP-14).
const SOURCE_DATE_CAUSES: ReadonlySet<SourceDropCause> = new Set([
  'publication_date_missing',
  'publication_date_malformed',
  'publication_date_in_future',
]);

/** Where a refusal or a reason to ignore the event shows, but a source's. */
function placeOf(reason: ImportRefusal['reason'] | ImportIgnoreReason): Located {
  if (TYPE_REASONS.has(reason)) {
    return TYPE;
  }
  if (PUBLIC_DATE_REASONS.has(reason)) {
    return PUBLIC_DATE;
  }
  return DESCRIPTION_REASONS.has(reason) ? DESCRIPTION : NO_SOURCE;
}

/** Where a refusal of the import's checks shows: a source too early, at its publication date. */
function refusedAt(refusal: ImportRefusal, inputs: MessageInputs): Located {
  return refusal.reason === 'source_before_public_date'
    ? sourceAt(refusal.sourcePosition, 'date', inputs)
    : placeOf(refusal.reason);
}

/** A typed date as the import reads its text: the day, and the time after a `T` (CL-IMP-31). */
function typedText({ on, time }: TypedDate): string {
  return time === null ? on : `${on}T${time}`;
}

/** The corrected event as the import's messages read it: its sources, which they quote. */
function researchEvent({ correction }: MessageInputs): ResearchEvent {
  return {
    eventType: undefined,
    publicDate: readDate(undefined),
    description: undefined,
    sources: (correction.sources ?? []).map((source) => ({
      url: source.url,
      outlet: source.outlet ?? undefined,
      title: source.title ?? undefined,
      publicationDate: readDate(typedText(source.publication)),
    })),
    context: { injuryReturn: undefined, gameStakes: undefined, detail: undefined },
    researchConfidence: undefined,
    unverifiedNote: undefined,
  };
}

/** The message of one problem, in the import's words, followed by the fix of the correction. */
function located(problem: EventProblem, at: Located, inputs: MessageInputs): ProblemMessage {
  const words = eventMessage(
    problem,
    { position: 1, event: researchEvent(inputs) },
    { writeCount: formatCount, maxSourceLeadDays: inputs.maxSourceLeadDays },
  );
  return {
    field: at.field,
    text: sentence('imports.correctionRefused', { problem: words.problem, fix: at.fix }),
  };
}

/** Where a problem of the checks shows, and its message. */
function problemMessage(problem: CorrectionProblem, inputs: MessageInputs): ProblemMessage {
  switch (problem.kind) {
    case 'refused': {
      return located(problem.refusal, refusedAt(problem.refusal, inputs), inputs);
    }
    case 'ignored': {
      return located(problem.reason, placeOf(problem.reason), inputs);
    }
    case 'source_dropped': {
      const part = SOURCE_DATE_CAUSES.has(problem.cause) ? 'date' : 'url';
      return located(problem, sourceAt(problem.position, part, inputs), inputs);
    }
    case 'too_many_sources': {
      const k = formatCount(problem.maxSourcesPerEvent);
      return { field: undefined, text: sentence('imports.correctionTooManySources', { k }) };
    }
  }
}

/**
 * The checks a correction fails (IMP-32, CL-IMP-37): each problem beside its field, and
 * in the summary those of no field, or what to do when every problem has its field.
 */
function failedChecks(
  problems: readonly CorrectionProblem[],
  inputs: MessageInputs,
): FailureMessage {
  const fieldErrors: Record<string, string[]> = {};
  const general: string[] = [];
  for (const problem of problems) {
    const { field, text } = problemMessage(problem, inputs);
    if (field === undefined) {
      general.push(text);
    } else {
      fieldErrors[field] = [...(fieldErrors[field] ?? []), text];
    }
  }
  return {
    message: general.length > 0 ? general.join(' ') : sentence('imports.correctionFieldsRefused'),
    fieldErrors,
  };
}

/** What is wrong with a text against the wording rules (DSN-20, DSN-21). */
function breachText(breach: TextRuleBreach): string {
  return breach.kind === 'too_long'
    ? sentence('imports.correctionTextTooLong', {
        k: formatCount(breach.length),
        max: formatCount(breach.maxLength),
      })
    : sentence('imports.correctionTextQuotationMark', { character: breach.character });
}

/** The errors of a text field, if it has any. */
function textErrors(field: string, problem: TextProblem | undefined): FieldErrors {
  if (problem === undefined) {
    return {};
  }
  return {
    [field]:
      problem === 'required'
        ? [sentence('imports.correctionTextRequired')]
        : problem.map((breach) => breachText(breach)),
  };
}

/** The fields that `events` refuses, each with what is wrong with it (IMP-32, DSN-20, DSN-21). */
function invalidFields(fields: CorrectionFieldErrors): FailureMessage {
  return {
    message: sentence('imports.correctionFieldsRefused'),
    fieldErrors: {
      ...(fields.eventTypeId !== undefined && {
        [FIELDS.eventType]: [sentence('imports.correctionTypeNotValidated')],
      }),
      ...textErrors(FIELDS.description, fields.description),
      ...textErrors(FIELDS.unverifiedNote, fields.unverifiedNote),
    },
  };
}

/**
 * What the form shows of a refused correction (IMP-32, CL-IMP-37, ADR 0015, CL-IHM-19):
 * each failed check of the import in its own words with the fix of the correction, beside
 * the field it concerns; the fields that `events` refuses; or why the event cannot take
 * this correction at all.
 */
export function refusalMessage(refusal: Refusal, inputs: MessageInputs): FailureMessage {
  switch (refusal.kind) {
    case 'failed_checks': {
      return failedChecks(refusal.problems, inputs);
    }
    case 'invalid_fields': {
      return invalidFields(refusal.fields);
    }
    case 'not_correctable': {
      return { message: sentence('imports.correctionContextOnly') };
    }
    case 'player_not_followed': {
      return { message: sentence('imports.correctionPlayerNotFollowed') };
    }
    case 'detected_event': {
      return { message: sentence('imports.correctionDetectedEvent') };
    }
    case 'no_longer_exists': {
      return { message: sentence('interface.itemNoLongerExists') };
    }
  }
}

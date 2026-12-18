// What grouping reads once and stores (CL-DET-02, CL-DET-03): its settings, a fact with its
// outcome, and a detected event created from a fact, alone or with its coverage group
// (DET-17, DET-21, DET-29, DET-30, CL-DET-10, CL-DET-27), for grouping.ts.
import 'server-only';

import { eq } from 'drizzle-orm';

import { articleAttachments, classificationFacts } from '@/lib/db';
import { createDetected } from '@/lib/events';
import { getParams } from '@/lib/params';
import { validatedSheets } from '@/lib/taxonomy';
import { formatDate, formatInstant, now, userDay } from '@/lib/time';
import { sentence } from '@/lib/wording';

import { byInstant } from './grouping-coverage';
import { refreshEvent, setMarks } from './grouping-reference';

import type { CoverageGroup, DatedArticle, WaitingFact } from './grouping-coverage';
import type { Thresholds } from './grouping-reference';
import type { ClassificationFactRow, NewClassificationFactRow } from './types';
import type { Transaction } from '@/lib/db';
import type {
  ClassificationOrigin,
  DetectedEvent,
  NewDetectedEvent,
  StoredEventMark,
} from '@/lib/events';
import type { ValidatedSheet } from '@/lib/taxonomy';

/**
 * A validated-type fact of a model's result that the detection threshold and the old-fact
 * rule let through (DET-16, DET-20, DET-24), with its columns as the caller would store
 * them: its description null when the answer checks replaced it (DET-21).
 */
export type ModelFact = Readonly<
  Pick<
    ClassificationFactRow,
    | 'eventTypeId'
    | 'detectionConfidence'
    | 'description'
    | 'novelty'
    | 'designatedEventId'
    | 'timingHintOn'
    | 'injuryReturn'
    | 'gameStakes'
    | 'justification'
  >
>;

/** A fact to store: its origin, its columns, and the event its model designated or its owner chose. */
export type Fact = Readonly<{
  origin: ClassificationOrigin;
  columns: ModelFact;
  target: number | null;
  reportedAs: number | null;
}>;

/** The part and the article of the result being grouped. */
export type ResultSource = DatedArticle &
  Readonly<{ resultId: number; partId: number; playerId: string; link: string }>;

/** The validated sheets, the coverage thresholds and the parameters that one grouping reads once. */
export type Settings = Readonly<{
  sheets: ReadonlyMap<string, ValidatedSheet>;
  thresholds: Thresholds;
  windowDays: number;
  zone: string;
}>;

/** What a stored fact's outcome sets, its description kept only while it is not relevant (DSN-15). */
export type Outcome = Pick<
  NewClassificationFactRow,
  | 'outcome'
  | 'notRelevantReason'
  | 'matchedHistoricalEventId'
  | 'supersededIntoEventId'
  | 'description'
>;

/** A fact to create an event from, with its group when it brings one to its threshold. */
export type Creation = Readonly<{
  source: ResultSource;
  fact: Fact;
  group: CoverageGroup<ResultSource> | null;
  settings: Settings;
  possibleDuplicate: boolean;
}>;

/**
 * The settings that one grouping reads once, at its call (CL-IMP-34, CL-DET-27, DET-21):
 * the validated sheets of the classification with their coverage thresholds, the
 * correspondence window `imports.duplicateMaxDateGapDays` and the owner's zone
 * `display.timeZone`, in which a template description is written.
 */
export async function settingsOf(tx: Transaction): Promise<Settings> {
  const validated = await validatedSheets(tx, 'classification');
  const params = await getParams(tx);
  return {
    sheets: new Map(validated.map((sheet) => [sheet.id, sheet])),
    thresholds: new Map(
      validated.flatMap(({ id, coverageThreshold }) =>
        coverageThreshold === null ? [] : [[id, coverageThreshold] as const],
      ),
    ),
    windowDays: params.get('imports.duplicateMaxDateGapDays'),
    zone: params.get('display.timeZone'),
  };
}

/** Stores `fact` in the result of `source` with its outcome, and gives its identifier. */
export async function storeFact(
  tx: Transaction,
  { source, fact }: Readonly<{ source: ResultSource; fact: Fact }>,
  outcome: Outcome,
): Promise<number> {
  const [row] = await tx
    .insert(classificationFacts)
    .values({
      classificationResultId: source.resultId,
      kind: 'validated_type',
      ...fact.columns,
      notRelevantReason: null,
      ...outcome,
    })
    .returning({ id: classificationFacts.id });
  if (row === undefined) {
    throw new Error('The insert of a fact returned no row.');
  }
  return row.id;
}

/**
 * The description an event gets when no fact's own can be kept (DET-21): its type, its
 * outlet and its date as a message designates an event (TEL-06), in the owner's zone, "no
 * later than" its day when the article's date is approximate, "date unknown" without one.
 */
export function templateDescription(
  typeName: string,
  article: Pick<DatedArticle, 'outletName' | 'at' | 'precision'>,
  zone: string,
): string {
  const { outletName: outlet, at, precision } = article;
  if (precision === 'none') {
    return sentence('notifications.reportedUndated', { type: typeName, outlet });
  }
  if (precision === 'exact') {
    const published = formatInstant(at, zone, 'full');
    return sentence('notifications.reportedAt', { type: typeName, outlet, published });
  }
  const published = formatDate(userDay(at, zone), 'full');
  return sentence('notifications.reportedNoLaterThan', { type: typeName, outlet, published });
}

/** The context indications as the classification gives them: an unknown one has no origin (DET-25). */
function contextOf(
  fact: Pick<WaitingFact, 'injuryReturn' | 'gameStakes'>,
): NewDetectedEvent['context'] {
  const { injuryReturn, gameStakes } = fact;
  return {
    injuryReturn:
      injuryReturn === null || injuryReturn === 'unknown'
        ? { value: 'unknown', origin: null }
        : { value: injuryReturn, origin: 'classification' },
    gameStakes:
      gameStakes === null || gameStakes === 'unknown'
        ? { value: 'unknown', origin: null }
        : { value: gameStakes, origin: 'classification' },
  };
}

/** The fact that dates the event, and so gives its description and context (CL-DET-27). */
function referenceFactOf({
  group,
  fact,
}: Creation): Pick<WaitingFact, 'description' | 'injuryReturn' | 'gameStakes'> {
  return group !== null && 'factId' in group.reference ? group.reference : fact.columns;
}

/** A fact of the new event: through a stored fact or, null, the fact being stored. */
type Attaching = Readonly<{
  articleId: number;
  factId: number | null;
  confidence: number | null;
  isFirst: boolean;
}>;

/**
 * The facts of the new event by instant, the fact being stored before its group's at one
 * instant, each with whether it attaches its article: the first of each article does, the
 * others are superseded into the event (CL-DET-03).
 */
function attachingOrder({ source, fact, group }: Creation): readonly Attaching[] {
  const stored = { ...source, factId: null, detectionConfidence: fact.columns.detectionConfidence };
  const seen = new Set<number>();
  return [stored, ...(group?.members ?? [])].toSorted(byInstant).map((each) => {
    const isFirst = !seen.has(each.articleId);
    seen.add(each.articleId);
    return {
      articleId: each.articleId,
      factId: each.factId,
      confidence: each.detectionConfidence,
      isFirst,
    };
  });
}

/** The event of `creation`, but for its description (DSN-06, DET-30, CL-DET-07, CL-DET-27). */
function newEventOf(
  creation: Creation,
  sheet: ValidatedSheet,
): Omit<NewDetectedEvent, 'description'> {
  const { source, fact, group } = creation;
  const dating = group?.reference ?? source;
  const own = referenceFactOf(creation);
  const confidences = attachingOrder(creation).flatMap(({ isFirst, confidence }) =>
    isFirst ? (confidence ?? []) : [],
  );
  return {
    playerId: source.playerId,
    eventTypeId: sheet.id,
    sheetVersionNumber: sheet.versionNumber,
    reference: {
      at: dating.at,
      precision: dating.precision,
      rule: group === null ? 'earliest_source' : 'coverage_threshold',
    },
    context: contextOf(own),
    detectionConfidence: confidences.length === 0 ? null : Math.max(...confidences),
    classificationOrigin: fact.origin,
  };
}

/**
 * Creates the event with the first of `descriptions` that the wording rules accept (DSN-20,
 * DSN-21), and gives it with whether that one was the first, the fact's own.
 */
async function createWithFirstAccepted(
  tx: Transaction,
  event: Omit<NewDetectedEvent, 'description'>,
  descriptions: readonly (string | null)[],
): Promise<Readonly<{ event: DetectedEvent; ownKept: boolean }>> {
  for (const [index, description] of descriptions.entries()) {
    const created =
      description === null ? null : await createDetected(tx, { ...event, description });
    if (created?.ok === true) {
      return { event: created.value, ownKept: index === 0 };
    }
  }
  throw new Error('Even the name of its type is refused as the description of a detected event.');
}

/**
 * Attaches each article of the new event once, through its first fact by instant, the
 * others of the same article superseded into it (CL-DET-03); its reference article is
 * marked as such (DET-30).
 */
async function attachArticles(tx: Transaction, creation: Creation, eventId: number): Promise<void> {
  const reference = (creation.group?.reference ?? creation.source).articleId;
  for (const { articleId, factId, isFirst } of attachingOrder(creation)) {
    const outcome: Outcome = isFirst
      ? { outcome: 'attached', notRelevantReason: null, description: null }
      : {
          outcome: 'superseded',
          notRelevantReason: null,
          supersededIntoEventId: eventId,
          description: null,
        };
    const stored = factId ?? (await storeFact(tx, creation, outcome));
    if (factId !== null) {
      await tx.update(classificationFacts).set(outcome).where(eq(classificationFacts.id, factId));
    }
    if (isFirst) {
      await tx.insert(articleAttachments).values({
        articleId,
        playerEventId: eventId,
        classificationFactId: stored,
        attachedAt: new Date(now()),
        isReference: articleId === reference,
      });
    }
  }
}

/**
 * Creates the detected event of `creation.fact` (DET-17, DET-29, DET-30, CL-DET-07,
 * CL-DET-10, CL-DET-27): of its player and type, under the version of its sheet in force,
 * dated at its article's retained instant with its precision or, for a coverage group, at
 * the article that brought the group to its threshold, whose fact gives its description and
 * context; with the highest confidence of the model's facts it attaches and the fact's origin. A
 * model's description that is missing or refused gives way to the template, then to the
 * type's name, and marks the event « description à vérifier » (DET-21); a historical event
 * of another type close to it marks it « doublon historique possible » (DET-58, CL-DET-10).
 * Its articles are attached to it, then it is refreshed (DET-32). Gives its identifier.
 */
export async function createEvent(tx: Transaction, creation: Creation): Promise<number> {
  const { source, fact, group, settings } = creation;
  const sheet = settings.sheets.get(fact.columns.eventTypeId);
  if (sheet === undefined) {
    throw new Error('Grouping creates an event of a type whose sheet is not validated.');
  }
  const template = templateDescription(sheet.name, group?.reference ?? source, settings.zone);
  const { event, ownKept } = await createWithFirstAccepted(tx, newEventOf(creation, sheet), [
    referenceFactOf(creation).description,
    template,
    sheet.name,
  ]);
  const marks: readonly StoredEventMark[] = [
    ...(!ownKept && fact.origin === 'model' ? (['description_to_review'] as const) : []),
    ...(creation.possibleDuplicate ? (['possible_historical_duplicate'] as const) : []),
  ];
  await setMarks(tx, { id: event.playerEventId, rowVersion: event.rowVersion }, marks);
  await attachArticles(tx, creation, event.playerEventId);
  await refreshEvent(tx, event, settings.thresholds);
  return event.playerEventId;
}

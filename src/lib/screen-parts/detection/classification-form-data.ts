// The names and values that the fields of an owner's classification send, and the two
// readings of them from a form's data, which the Server Actions of the classification queue
// and of the rescue share with the fields (DET-13, DET-49). A plain module: a server module
// that imported these names from a client component would get a client reference, not the
// values.

import { err, ok } from '@/lib/result';
import { sentence } from '@/lib/wording';

import type { Result } from '@/lib/result';
import type { FieldErrors } from '@/lib/ui';

/** The three fields of one player's classification. */
export type ClassificationPart = 'type' | 'attachment' | 'historical';

/** The value of "No event", which no type identifier can be: a slug holds no underscore. */
export const NO_EVENT = 'no_event';

/** The value of a new event, where the owner could attach the article to an event (DET-28). */
export const NEW_EVENT = 'new';

/** The answers to a historical event that reports the same fact (DET-58). */
export const DISTINCT = 'distinct';
export const GIVE_UP = 'give_up';

export type HistoricalAnswer = typeof DISTINCT | typeof GIVE_UP;

// `event-<identifier>`: a whole number of at least 1, which the integer column of an event
// holds up to 2^31 - 1, past which a query throws.
const EVENT_VALUE = /^event-([1-9]\d{0,9})$/u;
const MAX_EVENT_ID = 2_147_483_647;

/** The value of the event to attach the article to (DET-28). */
export function eventValue(eventId: number): string {
  return `event-${String(eventId)}`;
}

/** The event that `value` names, or null when no event can have that identifier. */
function eventIdOf(value: string): number | null {
  const digits = EVENT_VALUE.exec(value)?.[1];
  const id = digits === undefined ? null : Number(digits);
  return id !== null && id <= MAX_EVENT_ID ? id : null;
}

/**
 * The name of the field `part` of the classification kept under `fieldKey`, which keeps the
 * fields of two players of one form apart (DET-13, DET-49).
 */
export function classificationField(fieldKey: string, part: ClassificationPart): string {
  return `classification-${fieldKey}-${part}`;
}

/** The text that `formData` holds under `name`, or the empty text when it holds none. */
function textOf(formData: FormData, name: string): string {
  const value = formData.get(name);
  return typeof value === 'string' ? value : '';
}

/** What the owner chose in the type field: no event, or a type. */
export type ClassificationChoice =
  Readonly<{ kind: 'no_event' }> | Readonly<{ kind: 'type'; eventTypeId: string }>;

/** What the type field offered, and the player that its errors name, when the form asks several. */
export type ClassificationOffer = Readonly<{
  typeIds: readonly string[];
  offersNoEvent: boolean;
  playerName?: string | undefined;
}>;

/**
 * The choice of the type field: "No event" or a type, only among those that were offered
 * (DET-13, DET-49), else the error under the name of the field, which names the player when
 * one is given.
 */
export function classificationChoiceOf(
  formData: FormData,
  fieldKey: string,
  { typeIds, offersNoEvent, playerName }: ClassificationOffer,
): Result<ClassificationChoice, FieldErrors> {
  const name = classificationField(fieldKey, 'type');
  const value = textOf(formData, name);
  if (offersNoEvent && value === NO_EVENT) {
    return ok({ kind: 'no_event' });
  }
  if (typeIds.includes(value)) {
    return ok({ kind: 'type', eventTypeId: value });
  }
  return err({
    [name]:
      playerName === undefined
        ? sentence('detection.classifyTypeMissing')
        : sentence('detection.classifyTypeMissingFor', { player: playerName }),
  });
}

/** What the owner chose among the proposals. */
export type ClassificationAnswer = Readonly<{
  /** The event that the article joins; null for a new event or for a fact given up. */
  attachTo: number | null;
  /** The answer to the historical event that reports the same fact; null when not asked. */
  historical: HistoricalAnswer | null;
}>;

/** What the proposal fields asked, and the player that their errors name, when the form asks several. */
export type ClassificationQuestions = Readonly<{
  asksAttachment: boolean;
  asksHistorical: boolean;
  playerName?: string | undefined;
}>;

/** The event that the article joins, `new` for a new event, or the error of the field. */
function attachmentOf(
  formData: FormData,
  fieldKey: string,
  playerName: string | undefined,
): Result<number | typeof NEW_EVENT, FieldErrors> {
  const name = classificationField(fieldKey, 'attachment');
  const value = textOf(formData, name);
  const eventId = value === NEW_EVENT ? NEW_EVENT : eventIdOf(value);
  if (eventId !== null) {
    return ok(eventId);
  }
  return err({
    [name]:
      playerName === undefined
        ? sentence('detection.classifyAttachmentMissing')
        : sentence('detection.classifyAttachmentMissingFor', { player: playerName }),
  });
}

/** The answer to the historical event, or the error of the field. */
function historicalOf(
  formData: FormData,
  fieldKey: string,
  playerName: string | undefined,
): Result<HistoricalAnswer, FieldErrors> {
  const name = classificationField(fieldKey, 'historical');
  const value = textOf(formData, name);
  if (value === DISTINCT || value === GIVE_UP) {
    return ok(value);
  }
  return err({
    [name]:
      playerName === undefined
        ? sentence('detection.classifyHistoricalMissing')
        : sentence('detection.classifyHistoricalMissingFor', { player: playerName }),
  });
}

/**
 * The choice among the proposals (DET-28, DET-58): the event to join, when events were
 * offered, and the answer to a historical event, when one was shown. The latter is asked
 * only of a new event, since an attachment creates none, so an event to join answers
 * nothing more. An identifier of the right form passes, shown or not: the operation that
 * saves the choice judges the event again. Each error is under the name of its field and
 * names the player when one is given.
 */
export function classificationProposalOf(
  formData: FormData,
  fieldKey: string,
  { asksAttachment, asksHistorical, playerName }: ClassificationQuestions,
): Result<ClassificationAnswer, FieldErrors> {
  if (asksAttachment) {
    const attachment = attachmentOf(formData, fieldKey, playerName);
    if (!attachment.ok) {
      return attachment;
    }
    if (attachment.value !== NEW_EVENT) {
      return ok({ attachTo: attachment.value, historical: null });
    }
  }
  if (!asksHistorical) {
    return ok({ attachTo: null, historical: null });
  }
  const historical = historicalOf(formData, fieldKey, playerName);
  return historical.ok ? ok({ attachTo: null, historical: historical.value }) : historical;
}

// What the trace of a saved import keeps of the values of a result as it wrote them: a type
// and a date as read only in their shapes, and a whole-result warning with what it names, so
// that no free text of the result is stored (CL-IMP-02, DSN-18, DSN-32). Pure, and internal
// to the module, out of its barrel.
import type { DateReading, ResearchResult, ResultWarning } from '@/lib/ai-exchange';

// The shape of an event type's identifier, as `event_types_id_check` has it.
const TYPE_SHAPE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;
const MAX_TYPE_LENGTH = 50;

/** A type as read, trimmed, when it has the shape of an identifier; otherwise null. */
function typeAsRead(text: string | undefined): string | null {
  const trimmed = text?.trim();
  const isIdentifier =
    trimmed !== undefined && trimmed.length <= MAX_TYPE_LENGTH && TYPE_SHAPE.test(trimmed);
  return isIdentifier ? trimmed : null;
}

/**
 * A date as written, when it has the shape of a date of the format: it was read, or it
 * names a day that does not exist; otherwise null (CL-IMP-08).
 */
function dateAsRead(date: DateReading): string | null {
  if (date.ok) {
    return date.text;
  }
  return date.error.kind === 'nonexistent' ? date.error.text : null;
}

/**
 * The type and the date as read of an event set aside, each null when it has not its shape
 * (IMP-19, IMP-31, CL-IMP-02, DSN-18).
 */
export function valuesAsRead({
  eventType,
  publicDate,
}: Pick<ResearchResult['events'][number], 'eventType' | 'publicDate'>): Readonly<{
  eventTypeAsRead: string | null;
  dateAsRead: string | null;
}> {
  return { eventTypeAsRead: typeAsRead(eventType), dateAsRead: dateAsRead(publicDate) };
}

/** A whole-result warning as an item of `imports.result_warnings`: its kind and what it names. */
type StoredWarning = Readonly<{
  kind: ResultWarning['kind'];
  detail?: number | string | readonly (string | null)[];
}>;

type DetailedWarning = Extract<ResultWarning, Readonly<{ detail: unknown }>>;

type PlainWarning = Exclude<
  ResultWarning,
  DetailedWarning | Readonly<{ kind: 'other_request_to_do' }>
>;

/**
 * A warning with a detail: its count or position, or its declared types as read, and
 * nothing for the events out of order, whose rank could name an event later withdrawn.
 */
function storedDetail(warning: DetailedWarning): StoredWarning {
  switch (warning.kind) {
    case 'unknown_fields':
    case 'lead_ignored':
    case 'limitation_ignored':
    case 'limitation_citation_marker': {
      return { kind: warning.kind, detail: warning.detail };
    }
    case 'events_not_sorted': {
      return { kind: warning.kind };
    }
    case 'declared_type_not_requested': {
      return { kind: warning.kind, detail: warning.detail.map((type) => typeAsRead(type)) };
    }
  }
}

/** A warning that names nothing: its kind alone. */
function storedPlain(warning: PlainWarning): StoredWarning {
  switch (warning.kind) {
    case 'player_name_differs':
    case 'format_or_version_missing':
    case 'version_normalized':
    case 'lists_missing':
    case 'covered_period_clamped':
    case 'covered_period_time_ignored':
    case 'covered_type_repeated': {
      return { kind: warning.kind };
    }
  }
}

/**
 * A whole-result warning as `imports.result_warnings` stores it (IMP-31, CL-IMP-02): its
 * kind, with the count, the position, the reference or the types that it names, and no
 * free text of the result. Its switches have no default branch, so that a new kind of
 * warning fails the type check until it is stored.
 */
export function storedWarning(warning: ResultWarning): StoredWarning {
  if ('detail' in warning) {
    return storedDetail(warning);
  }
  return warning.kind === 'other_request_to_do'
    ? { kind: warning.kind, detail: warning.reference }
    : storedPlain(warning);
}

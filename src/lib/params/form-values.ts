import { err, ok } from '@/lib/result';

import { ENTRIES } from './catalog';
import { refusalOf } from './relations';

import type { ParamValue } from './catalog';
import type { OverridableKey } from './entry';
import type { ValueInput } from './inputs';
import type { SaveRefusal } from './overrides';
import type { Result } from '@/lib/result';

// A number as a form writes it: an optional minus sign, digits, and an optional fraction
// of a dot and digits. No exponent, no hexadecimal, no thousands separator.
const NUMBER = /^-?\d+(?:\.\d+)?$/u;
// The number of a decimal, whose fraction may also follow a comma, the one separator that
// the decimal keypad of a French phone shows.
const DECIMAL_NUMBER = /^-?\d+(?:[.,]\d+)?$/u;
// What separates the items of a list in its one text: a comma or a line break.
const LIST_SEPARATOR = /[,\n\r]/u;
// What a list's items are joined with in its one text, which drops line breaks.
const LIST_JOINER = ', ';
// What a switch that is on sends; one that is off sends nothing.
const SWITCH_ON = 'on';

/** The trimmed texts of a form's entries, a switch that is off as null. */
type Texts = readonly (string | null)[];

/** The value that the entries of a control stand for, before `parse` judges it. */
type Candidate = Readonly<{ value: unknown }> | undefined;

/** The entries as trimmed texts, or nothing when one is neither a text nor null, a `File`. */
function textsOf(entered: readonly unknown[]): Texts | undefined {
  const texts = entered.map((entry) => (typeof entry === 'string' ? entry.trim() : entry));
  return texts.every((text): text is string | null => text === null || typeof text === 'string')
    ? texts
    : undefined;
}

/** The one text of `texts`, when they hold one text and nothing else. */
function oneText(texts: Texts): string | undefined {
  const [text, ...rest] = texts;
  return typeof text === 'string' && rest.length === 0 ? text : undefined;
}

/** The number that `text` writes by `pattern`, its comma read as a dot. */
function numberIn(text: string | undefined, pattern: RegExp): Candidate {
  return text !== undefined && pattern.test(text)
    ? { value: Number(text.replace(',', '.')) }
    : undefined;
}

/** The items of a list's one text: split on commas and line breaks, trimmed, none empty. */
const itemsIn = (text: string): readonly string[] =>
  text
    .split(LIST_SEPARATOR)
    .map((item) => item.trim())
    .filter((item) => item !== '');

/** The one text as it is. */
function asText(texts: Texts): Candidate {
  const text = oneText(texts);
  return text === undefined ? undefined : { value: text };
}

/** The items of the one text, as they are. */
function asList(texts: Texts): Candidate {
  const text = oneText(texts);
  return text === undefined ? undefined : { value: itemsIn(text) };
}

/** A whole number or a quota limit: the dot alone separates a fraction. */
const asNumber = (texts: Texts): Candidate => numberIn(oneText(texts), NUMBER);

/** A decimal: a dot or a comma separates its fraction. */
const asDecimal = (texts: Texts): Candidate => numberIn(oneText(texts), DECIMAL_NUMBER);

/** The candidate of a switch: on, or off when it sent nothing or an empty text. */
function asSwitch(texts: Texts): Candidate {
  const [text, ...rest] = texts;
  if (rest.length > 0) {
    return undefined;
  }
  if (text === SWITCH_ON) {
    return { value: true };
  }
  return text === null || text === '' ? { value: false } : undefined;
}

/** The minutes of the one text, each written as a number. */
function asMinutes(texts: Texts): Candidate {
  const text = oneText(texts);
  const items = text === undefined ? undefined : itemsIn(text);
  return items?.every((item) => NUMBER.test(item)) === true
    ? { value: items.map(Number) }
    : undefined;
}

/** A range from its two texts, the start then the end. */
function asRange(texts: Texts): Candidate {
  const [start, end, ...rest] = texts;
  return typeof start === 'string' && typeof end === 'string' && rest.length === 0
    ? { value: { start, end } }
    : undefined;
}

/**
 * The reader of the entries of each kind of input: a new kind without one does not
 * compile. A tag of several words is a computed key, since it keeps its stored spelling.
 */
const READERS: Readonly<Record<ValueInput['kind'], (texts: Texts) => Candidate>> = {
  integer: asNumber,
  decimal: asDecimal,
  toggle: asSwitch,
  choice: asText,
  ['time_of_day']: asText,
  ['times_of_day']: asList,
  ['time_range']: asRange,
  ['increasing_minutes']: asMinutes,
  ['domain_list']: asList,
  ['model_id']: asText,
  ['time_zone']: asText,
  ['optional_https_address']: asText,
  ['quota_limit']: asNumber,
};

/**
 * The value of `key` that the entries of its form's controls give, in their order, as
 * `FormData.get` gives them (TRV-35, CL-TRV-16): one entry for every kind but a time
 * range, which takes its start then its end; a switch that is off gives null. Every text
 * is trimmed. A number is digits with an optional minus sign and an optional fraction
 * after a dot, or, for a decimal alone, after a comma too; a list is one text whose items
 * a comma or a line break separates. The key's own `parse` judges the value, so a
 * malformed entry and a value outside the bounds get the refusal that `setParam` gives,
 * with the same plain explanation; `setParam` checks the value again when it saves it.
 */
export function valueFromForm<K extends OverridableKey>(
  key: K,
  entered: readonly unknown[],
): Result<ParamValue<K>, Extract<SaveRefusal<K>, Readonly<{ kind: 'out_of_bounds' }>>> {
  const { kind } = ENTRIES[key];
  const texts = textsOf(entered);
  const candidate = texts === undefined ? undefined : READERS[kind.input.kind](texts);
  const value = candidate === undefined ? undefined : kind.parse(candidate.value);
  return value === undefined
    ? err({ kind: 'out_of_bounds', explanation: refusalOf(key) })
    : ok(value);
}

/**
 * `value` as the controls of its form hold it, which `valueFromForm` reads back to the
 * same value (TRV-34): no value or a switch that is off is an empty text, a switch that is
 * on "on", a list one text, a time range its start and its end.
 */
export function formValuesOf(value: ParamValue<OverridableKey>): readonly string[] {
  if (value === null || value === false) {
    return [''];
  }
  if (value === true) {
    return [SWITCH_ON];
  }
  if (typeof value === 'object') {
    return 'start' in value ? [value.start, value.end] : [value.join(LIST_JOINER)];
  }
  return [String(value)];
}

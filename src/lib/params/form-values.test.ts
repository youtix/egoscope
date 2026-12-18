import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { ENTRIES, OVERRIDABLE_KEYS } from './catalog';
import { formValuesOf, valueFromForm } from './form-values';
import { refusalOf } from './relations';
import { MINUTES_PER_DAY, MINUTES_PER_HOUR } from './units';

import type { ParamValue } from './catalog';
import type { OverridableKey } from './entry';
import type { ValueInput } from './inputs';

/** A value of some parameter, as `formValuesOf` takes it. */
type Value = ParamValue<OverridableKey>;
type InputKind = ValueInput['kind'];
type InputOf = { readonly [T in InputKind]: Extract<ValueInput, Readonly<{ kind: T }>> };

/** The values that an input allows, and some that lie just outside, where its kind tells. */
type Probe<T extends InputKind> = Readonly<{
  allowed: (input: InputOf[T]) => fc.Arbitrary<Value>;
  outside: (input: InputOf[T]) => readonly Value[];
}>;

// Draws per parameter: 130 parameters, each judged without a database.
const RUNS_PER_KEY = 25;
// One code point outside the basic plane, two UTF-16 units.
const EMOJI = '😀';
const ADDRESS_PREFIX = 'https://example.org/';
const TIME_ZONES = ['Europe/Paris', 'America/New_York', 'UTC', 'Asia/Calcutta', 'Pacific/Chatham'];
const DOMAIN = /^[a-z\d]{1,12}\.[a-z]{2,6}$/u;
const MODEL_CHARACTERS = ['a', 'Z', '9', '-', '/', '.', ':', 'é', EMOJI];
const PAD = 2;

/** The time of day `minutes` after midnight, HH:MM. */
const clock = (minutes: number): string =>
  `${String(Math.floor(minutes / MINUTES_PER_HOUR)).padStart(PAD, '0')}:${String(minutes % MINUTES_PER_HOUR).padStart(PAD, '0')}`;

/** `count` times of day spread evenly over the day from midnight. */
const evenlySpaced = (count: number): readonly string[] =>
  Array.from({ length: count }, (_, index) => clock(Math.floor((index * MINUTES_PER_DAY) / count)));

/** `count` distinct domain names. */
const domains = (count: number): readonly string[] =>
  Array.from({ length: count }, (_, index) => `site${String(index)}.example`);

/** An https address of `length` code points. */
const address = (length: number): string =>
  `${ADDRESS_PREFIX}${EMOJI.repeat(length - ADDRESS_PREFIX.length)}`;

/** A time of day, HH:MM. */
const anyClock = fc.integer({ min: 0, max: MINUTES_PER_DAY - 1 }).map((minutes) => clock(minutes));

/** A whole number from `min` to `max`. */
const integers = ({ min, max }: Readonly<{ min: number; max: number }>) => fc.integer({ min, max });

/**
 * From `minCount` to `maxCount` times on distinct slots of `gapMinutes`, all shifted
 * alike, so that they keep their gap, around midnight too.
 */
function spacedTimes({ minCount, maxCount, gapMinutes }: InputOf['times_of_day']) {
  const slot = fc.integer({ min: 0, max: Math.floor(MINUTES_PER_DAY / gapMinutes) - 1 });
  const slots = fc.uniqueArray(slot, { minLength: minCount, maxLength: maxCount });
  const shift = fc.integer({ min: 0, max: gapMinutes - 1 });
  return fc
    .tuple(slots, shift)
    .map(([chosen, by]) => chosen.map((index) => clock(index * gapMinutes + by)));
}

// A tag of several words is a computed key, since it keeps its stored spelling.
const PROBES: { readonly [T in InputKind]: Probe<T> } = {
  integer: { allowed: integers, outside: ({ min, max }) => [min - 1, max + 1] },
  ['quota_limit']: { allowed: integers, outside: ({ min, max }) => [min - 1, max + 1] },
  decimal: {
    allowed: ({ min, max, step }) =>
      fc
        .integer({ min: 0, max: Math.round((max - min) / step) })
        .map((steps) => min + steps * step),
    outside: ({ min, max, step }) => [min - step, max + step, min + step / PAD],
  },
  toggle: { allowed: () => fc.boolean(), outside: () => [] },
  choice: {
    allowed: ({ options }) => fc.constantFrom(...options.map(({ code }) => code)),
    outside: () => ['not_an_option'],
  },
  ['time_of_day']: { allowed: () => anyClock, outside: () => ['24:00', '7:30'] },
  ['times_of_day']: {
    allowed: spacedTimes,
    outside: ({ minCount, maxCount, gapMinutes }) => [
      evenlySpaced(minCount - 1),
      evenlySpaced(maxCount + 1),
      [clock(0), clock(gapMinutes - 1)],
      ['16:30', '16:30'],
    ],
  },
  ['time_range']: {
    allowed: () => fc.record({ start: anyClock, end: anyClock }),
    outside: () => [{ start: '24:00', end: '08:00' }],
  },
  ['increasing_minutes']: {
    allowed: ({ maxCount, eachMax }) =>
      fc
        .uniqueArray(fc.integer({ min: 1, max: eachMax }), { minLength: 1, maxLength: maxCount })
        .map((minutes) => minutes.toSorted((left, right) => left - right)),
    outside: ({ maxCount, eachMax }) => [
      Array.from({ length: maxCount + 1 }, (_, index) => index + 1),
      [eachMax + 1],
      [],
      [5, 1],
    ],
  },
  ['domain_list']: {
    allowed: ({ maxCount }) =>
      fc.oneof(
        fc.constant(domains(maxCount)),
        fc.uniqueArray(fc.stringMatching(DOMAIN), { maxLength: maxCount }),
      ),
    outside: ({ maxCount }) => [domains(maxCount + 1)],
  },
  ['model_id']: {
    allowed: ({ maxLength }) =>
      fc.oneof(
        fc.constant(EMOJI.repeat(maxLength)),
        fc
          .array(fc.constantFrom(...MODEL_CHARACTERS), { minLength: 1, maxLength })
          .map((characters) => characters.join('')),
      ),
    outside: ({ maxLength }) => [EMOJI.repeat(maxLength + 1)],
  },
  ['time_zone']: { allowed: () => fc.constantFrom(...TIME_ZONES), outside: () => ['Mars/Olympus'] },
  ['optional_https_address']: {
    allowed: ({ maxLength }) =>
      fc.oneof(
        fc.constant(''),
        fc.constant(address(maxLength)),
        fc.webUrl({ validSchemes: ['https'] }),
      ),
    outside: ({ maxLength }) => [address(maxLength + 1)],
  },
};

/** The values that `input` allows. */
const allowedBy = <T extends InputKind>(kind: T, input: InputOf[T]) => PROBES[kind].allowed(input);

/** Values just outside what `input` allows. */
const outsideOf = <T extends InputKind>(kind: T, input: InputOf[T]) => PROBES[kind].outside(input);

/** The refusal of a value of `key`, as `setParam` gives it. */
const refused = (key: OverridableKey) => ({
  ok: false,
  error: { kind: 'out_of_bounds', explanation: refusalOf(key) },
});

/** What `valueFromForm` makes of each of `entries` for `key`. */
const read = (key: OverridableKey, entries: readonly (readonly unknown[])[]) =>
  entries.map((entered) => valueFromForm(key, entered));

describe('the value that a form gives', () => {
  it('[CL-TRV-16] [TRV-35] accepts every value that the input of a parameter allows, and reads it back from its form values', () => {
    for (const key of OVERRIDABLE_KEYS) {
      const { input, parse } = ENTRIES[key].kind;
      fc.assert(
        fc.property(allowedBy(input.kind, input), (value) => {
          const parsed = parse(value);

          expect(parsed).toBeDefined();
          expect(valueFromForm(key, formValuesOf(value))).toStrictEqual({
            ok: true,
            value: parsed,
          });
        }),
        { numRuns: RUNS_PER_KEY },
      );
    }
  });

  it('[CL-TRV-16] [TRV-35] refuses a value just outside what the input of a parameter allows, with the refusal of setParam', () => {
    const outcomes = OVERRIDABLE_KEYS.flatMap((key) => {
      const { input, parse } = ENTRIES[key].kind;
      return outsideOf(input.kind, input).map((value) => ({
        key,
        value,
        parsed: parse(value),
        read: valueFromForm(key, formValuesOf(value)),
      }));
    });

    expect(outcomes).toStrictEqual(
      outcomes.map(({ key, value }) => ({ key, value, parsed: undefined, read: refused(key) })),
    );
    expect(outcomes).toHaveLength(240);
  });

  it('[CL-TRV-16] [TRV-35] reads an integer written with digits and a dot alone, trimmed, from one text', () => {
    const key = 'players.maxActive';

    expect(read(key, [[' 30 '], ['30.0']])).toStrictEqual([
      { ok: true, value: 30 },
      { ok: true, value: 30 },
    ]);
    expect(
      read(key, [
        [''],
        ['0x1E'],
        ['1e1'],
        ['Infinity'],
        ['.5'],
        ['30.'],
        ['1,440'],
        ['1,0'],
        [30],
        ['30', '31'],
        [null],
        [],
        [new File(['30'], 'value.txt')],
      ]),
    ).toStrictEqual(Array.from({ length: 13 }, () => refused(key)));
    expect(valueFromForm(key, ['101'])).toStrictEqual({
      ok: false,
      error: {
        kind: 'out_of_bounds',
        explanation:
          'Maximum active players accepts 1 to 100 active players, at least the indicative minimum.',
      },
    });
  });

  it('[CL-TRV-16] [TRV-35] reads a decimal written with a dot or a comma, and refuses one off its step', () => {
    const key = 'sensitivity.possibleSignalToNoise';

    expect(read(key, [['2.5'], ['2,5'], [' 10 ']])).toStrictEqual([
      { ok: true, value: 2.5 },
      { ok: true, value: 2.5 },
      { ok: true, value: 10 },
    ]);
    expect(
      read(key, [
        ['2.55'],
        ['2,5,0'],
        ['2.5,0'],
        ['1e1'],
        ['.5'],
        [',5'],
        ['2.'],
        ['2,'],
        ['Infinity'],
        [''],
      ]),
    ).toStrictEqual(Array.from({ length: 10 }, () => refused(key)));
  });

  it('[CL-TRV-16] [TRV-35] needs a digit before the fraction and the end of a number whose minimum is 0, and reads minus zero as zero', () => {
    const integerKey = 'players.indicativeMin';
    const decimalKey = 'sensitivity.possibleMeanGap';

    expect(read(integerKey, [[''], ['.0'], ['0.'], [' ']])).toStrictEqual(
      Array.from({ length: 4 }, () => refused(integerKey)),
    );
    expect(valueFromForm(integerKey, [''])).toStrictEqual({
      ok: false,
      error: {
        kind: 'out_of_bounds',
        explanation:
          'Indicative minimum of players accepts 0 to 100 active players, at most the maximum; 0 means no reminder.',
      },
    });
    expect(read(decimalKey, [[''], ['.0'], [',0'], ['0.'], ['0,']])).toStrictEqual(
      Array.from({ length: 5 }, () => refused(decimalKey)),
    );
    expect([
      ...read(integerKey, [['-0'], ['-0.0'], ['0']]),
      ...read(decimalKey, [['-0'], ['-0,0'], ['0']]),
    ]).toStrictEqual(Array.from({ length: 6 }, () => ({ ok: true, value: 0 })));
  });

  it('[CL-TRV-16] [TRV-35] reads a switch on from "on" and off from nothing, and refuses anything else', () => {
    const key = 'imports.linkCheckEnabled';

    expect(read(key, [['on'], [null], [''], [' on ']])).toStrictEqual([
      { ok: true, value: true },
      { ok: true, value: false },
      { ok: true, value: false },
      { ok: true, value: true },
    ]);
    expect(read(key, [['on', null], [], [new File([], 'on')]])).toStrictEqual(
      Array.from({ length: 3 }, () => refused(key)),
    );
    expect(valueFromForm(key, ['yes'])).toStrictEqual({
      ok: false,
      error: { kind: 'out_of_bounds', explanation: 'Link check accepts on / off.' },
    });
  });

  it('[CL-TRV-16] [TRV-35] reads a list from one text split on commas and line breaks', () => {
    expect(
      read('collection.times', [
        ['23:00, 16:30'],
        ['16:30\n23:00'],
        ['16:30\r23:00'],
        [' 16:30 ,, \r\n 23:00 ,'],
      ]),
    ).toStrictEqual(Array.from({ length: 4 }, () => ({ ok: true, value: ['16:30', '23:00'] })));
    expect(read('collection.times', [['16:30, 16:45'], ['16:30', '23:00'], [null]])).toStrictEqual(
      Array.from({ length: 3 }, () => refused('collection.times')),
    );
    expect(read('imports.disallowedSourceDomains', [[''], ['x.com, reddit.com']])).toStrictEqual([
      { ok: true, value: [] },
      { ok: true, value: ['reddit.com', 'x.com'] },
    ]);
  });

  it('[CL-TRV-16] [TRV-35] reads increasing minutes, each written as a number', () => {
    const key = 'notifications.retryIntervalsMinutes';

    expect(read(key, [['1, 5, 15'], ['1\n5']])).toStrictEqual([
      { ok: true, value: [1, 5, 15] },
      { ok: true, value: [1, 5] },
    ]);
    expect(
      read(key, [['5, 1'], ['1, 0x10'], ['1, 1e1'], ['1;5'], [''], [null], ['1', '5']]),
    ).toStrictEqual(Array.from({ length: 7 }, () => refused(key)));
  });

  it('[CL-TRV-16] [TRV-35] reads a time range from its start then its end', () => {
    const key = 'notifications.quietHours';

    expect(valueFromForm(key, [' 23:00 ', '08:00'])).toStrictEqual({
      ok: true,
      value: { start: '23:00', end: '08:00' },
    });
    expect(
      read(key, [['23:00'], ['23:00', '08:00', '09:00'], [null, '08:00'], ['23:00', null]]),
    ).toStrictEqual(Array.from({ length: 4 }, () => refused(key)));
  });

  it('[CL-TRV-16] [TRV-35] reads a quota limit like an integer, and refuses it blank', () => {
    const key = 'quotas.statsSource.requestsPerDay';

    expect(read(key, [['5000'], ['5000.0']])).toStrictEqual([
      { ok: true, value: 5000 },
      { ok: true, value: 5000 },
    ]);
    expect(read(key, [['5,000'], ['5e3']])).toStrictEqual([refused(key), refused(key)]);
    expect(valueFromForm(key, [''])).toStrictEqual({
      ok: false,
      error: {
        kind: 'out_of_bounds',
        explanation:
          'Quota limits per service — the stats source, requests a day accepts empty until entered, then an integer of at least 1; an unset limit fails the installation check.',
      },
    });
  });

  it('[CL-TRV-16] [TRV-35] reads a text as it is, trimmed', () => {
    expect([
      valueFromForm('backups.weekday', [' every_day ']),
      valueFromForm('display.timeZone', [' europe/paris ']),
      valueFromForm('display.researchToolUrl', ['  ']),
      valueFromForm('languageModel.primaryModel', [' org/model-1 ']),
    ]).toStrictEqual([
      { ok: true, value: 'every_day' },
      { ok: true, value: 'Europe/Paris' },
      { ok: true, value: '' },
      { ok: true, value: 'org/model-1' },
    ]);
    expect(read('backups.weekday', [[null], ['monday', 'tuesday'], ['Monday']])).toStrictEqual(
      Array.from({ length: 3 }, () => refused('backups.weekday')),
    );
  });

  it('[TRV-34] writes each value as the controls of its form hold it', () => {
    expect(
      [null, true, false, 2.5, ['16:30', '23:00'], { start: '23:00', end: '08:00' }].map((value) =>
        formValuesOf(value),
      ),
    ).toStrictEqual([[''], ['on'], [''], ['2.5'], ['16:30, 23:00'], ['23:00', '08:00']]);
    expect([formValuesOf('monday'), formValuesOf([1, 5, 15])]).toStrictEqual([
      ['monday'],
      ['1, 5, 15'],
    ]);
  });
});

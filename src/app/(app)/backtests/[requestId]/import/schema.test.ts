import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { PREVIEW_FIELDS } from './preview-fields';
import { readPreviewForm } from './schema';

import type { CheckDecisions } from '@/lib/imports';

type Field = readonly [name: string, value: FormDataEntryValue];

const NO_DECISION: CheckDecisions = {
  mode: undefined,
  splitChoices: [],
  answers: [],
  declined: [],
  verdicts: [],
};
const NOT_CONFIRMED = { partialImport: false, canceledRequest: false, attachment: false };
const MALFORMED = { ok: false, error: 'malformed_form' };

/** The form that sends `fields`, in their order. */
function formOf(fields: readonly Field[]): FormData {
  const formData = new FormData();
  for (const [name, value] of fields) {
    formData.append(name, value);
  }
  return formData;
}

/** What the form that sends `fields` reads as. */
const read = (...fields: readonly Field[]): ReturnType<typeof readPreviewForm> =>
  readPreviewForm(formOf(fields));

/** The answer for a form of decisions alone. */
const decided = (decisions: Partial<CheckDecisions>): unknown => ({
  ok: true,
  value: { decisions: { ...NO_DECISION, ...decisions }, confirmed: NOT_CONFIRMED },
});

describe('the fields of the form of an import preview', () => {
  it('[IMP-28] reads an empty form as no decision and no confirmation', () => {
    expect(read()).toStrictEqual(decided({}));
  });

  it.each(['addition', 'replacement'] as const)('[IMP-28] reads the mode %s', (mode) => {
    expect(read([PREVIEW_FIELDS.mode, mode])).toStrictEqual(decided({ mode }));
  });

  it.each([
    ['ignore', 'ignore'],
    ['type:public-humiliation', { typeId: 'public-humiliation' }],
    ['type:ignore', { typeId: 'ignore' }],
    ['type:type:x', { typeId: 'type:x' }],
  ] as const)('[IMP-11] [TAX-30] reads the split choice %s', (value, choice) => {
    expect(read([PREVIEW_FIELDS.splitChoice(2), value])).toStrictEqual(
      decided({ splitChoices: [{ position: 2, choice }] }),
    );
  });

  it.each(['same_fact', 'distinct_facts'] as const)(
    '[IMP-25] reads the answer %s on a possible duplicate',
    (answer) => {
      expect(read([PREVIEW_FIELDS.answer(2, 41), answer])).toStrictEqual(
        decided({ answers: [{ position: 2, playerEventId: 41, answer }] }),
      );
    },
  );

  it('[IMP-26] reads the box "Distinct events" as the answer that keeps the event', () => {
    expect(read([PREVIEW_FIELDS.keepAsDistinct(2, 41), 'on'])).toStrictEqual(
      decided({ answers: [{ position: 2, playerEventId: 41, answer: 'keep_as_distinct' }] }),
    );
  });

  it('[IMP-37] reads the box "Don\'t record" as an event declined', () => {
    expect(read([PREVIEW_FIELDS.declined(2), 'on'])).toStrictEqual(decided({ declined: [2] }));
  });

  it.each(['consistent', 'inconsistent', 'inaccessible'] as const)(
    '[IMP-23] reads the verdict %s on a source',
    (verdict) => {
      expect(read([PREVIEW_FIELDS.verdict(2, 3), verdict])).toStrictEqual(
        decided({ verdicts: [{ position: 2, sourcePosition: 3, verdict }] }),
      );
    },
  );

  it.each(['partialImport', 'canceledRequest', 'attachment'] as const)(
    '[IMP-24] [IMP-08] [IMP-07] reads the box %s as that confirmation alone, no decision',
    (box) => {
      expect(read([PREVIEW_FIELDS[box], 'on'])).toStrictEqual({
        ok: true,
        value: { decisions: NO_DECISION, confirmed: { ...NOT_CONFIRMED, [box]: true } },
      });
    },
  );
});

describe('the whole form of an import preview', () => {
  it('[IMP-28] [IMP-25] [IMP-26] [IMP-11] [IMP-37] [IMP-23] sorts by position, then by saved event or source, whatever the order sent', () => {
    expect(
      read(
        [PREVIEW_FIELDS.verdict(10, 1), 'inaccessible'],
        [PREVIEW_FIELDS.verdict(2, 11), 'consistent'],
        [PREVIEW_FIELDS.verdict(2, 3), 'inconsistent'],
        [PREVIEW_FIELDS.declined(10), 'on'],
        [PREVIEW_FIELDS.declined(9), 'on'],
        [PREVIEW_FIELDS.attachment, 'on'],
        [PREVIEW_FIELDS.keepAsDistinct(2, 7), 'on'],
        [PREVIEW_FIELDS.answer(10, 5), 'same_fact'],
        [PREVIEW_FIELDS.answer(2, 41), 'distinct_facts'],
        [PREVIEW_FIELDS.splitChoice(10), 'type:coach-conflict'],
        [PREVIEW_FIELDS.splitChoice(4), 'ignore'],
        [PREVIEW_FIELDS.mode, 'replacement'],
      ),
    ).toStrictEqual({
      ok: true,
      value: {
        decisions: {
          mode: 'replacement',
          splitChoices: [
            { position: 4, choice: 'ignore' },
            { position: 10, choice: { typeId: 'coach-conflict' } },
          ],
          answers: [
            { position: 2, playerEventId: 7, answer: 'keep_as_distinct' },
            { position: 2, playerEventId: 41, answer: 'distinct_facts' },
            { position: 10, playerEventId: 5, answer: 'same_fact' },
          ],
          declined: [9, 10],
          verdicts: [
            { position: 2, sourcePosition: 3, verdict: 'inconsistent' },
            { position: 2, sourcePosition: 11, verdict: 'consistent' },
            { position: 10, sourcePosition: 1, verdict: 'inaccessible' },
          ],
        },
        confirmed: { partialImport: false, canceledRequest: false, attachment: true },
      },
    });
  });

  it('[IMP-25] [IMP-26] puts the answer on a possible duplicate before "Distinct events" for the same pair', () => {
    const answer: Field = [PREVIEW_FIELDS.answer(2, 41), 'same_fact'];
    const kept: Field = [PREVIEW_FIELDS.keepAsDistinct(2, 41), 'on'];
    const both = decided({
      answers: [
        { position: 2, playerEventId: 41, answer: 'same_fact' },
        { position: 2, playerEventId: 41, answer: 'keep_as_distinct' },
      ],
    });

    expect(read(kept, answer)).toStrictEqual(both);
    expect(read(answer, kept)).toStrictEqual(both);
  });

  it('[IMP-28] [IMP-25] [IMP-26] [IMP-11] [IMP-37] [IMP-23] [IMP-24] takes an empty value for no decision and no confirmation', () => {
    expect(
      read(
        [PREVIEW_FIELDS.mode, ''],
        [PREVIEW_FIELDS.splitChoice(1), ''],
        [PREVIEW_FIELDS.answer(1, 2), ''],
        [PREVIEW_FIELDS.keepAsDistinct(1, 2), ''],
        [PREVIEW_FIELDS.declined(1), ''],
        [PREVIEW_FIELDS.verdict(1, 2), ''],
        [PREVIEW_FIELDS.partialImport, ''],
      ),
    ).toStrictEqual(decided({}));
  });

  it('[IMP-28] leaves out a name that the preview does not write, whatever its value and however often it comes', () => {
    expect(
      read(
        ['text', 'a pasted result'],
        ['text', 'a pasted result'],
        ['declined:0', 'on'],
        ['replacement', 'on'],
        ['upload', new File(['x'], 'x.txt')],
        [PREVIEW_FIELDS.mode, 'addition'],
      ),
    ).toStrictEqual(decided({ mode: 'addition' }));
  });

  it.each<[string, readonly Field[]]>([
    ['the mode that the check chooses alone', [[PREVIEW_FIELDS.mode, 'first_import']]],
    ['a split choice outside its list', [[PREVIEW_FIELDS.splitChoice(1), 'public-humiliation']]],
    ['a split choice without its type', [[PREVIEW_FIELDS.splitChoice(1), 'type:']]],
    ['an answer that only the box gives', [[PREVIEW_FIELDS.answer(1, 2), 'keep_as_distinct']]],
    ['a box "Distinct events" not sent as "on"', [[PREVIEW_FIELDS.keepAsDistinct(1, 2), 'true']]],
    ['a box "Don\'t record" not sent as "on"', [[PREVIEW_FIELDS.declined(1), 'off']]],
    ['a verdict outside its list', [[PREVIEW_FIELDS.verdict(1, 2), 'unknown']]],
    ['a confirmation not sent as "on"', [[PREVIEW_FIELDS.partialImport, 'ON']]],
    ['a file for a decision', [[PREVIEW_FIELDS.declined(1), new File(['on'], 'on')]]],
    ['an empty file for a confirmation', [[PREVIEW_FIELDS.canceledRequest, new File([], '')]]],
    [
      'a field sent twice with one value',
      [
        [PREVIEW_FIELDS.declined(1), 'on'],
        [PREVIEW_FIELDS.declined(1), 'on'],
      ],
    ],
    [
      'a field sent twice, once empty',
      [
        [PREVIEW_FIELDS.splitChoice(1), ''],
        [PREVIEW_FIELDS.splitChoice(1), 'ignore'],
      ],
    ],
    [
      'a confirmation sent twice',
      [
        [PREVIEW_FIELDS.attachment, 'on'],
        [PREVIEW_FIELDS.attachment, 'on'],
      ],
    ],
  ])('[IMP-28] [IMP-24] refuses the form whole for %s', (_case, fields) => {
    expect(read([PREVIEW_FIELDS.verdict(9, 9), 'consistent'], ...fields)).toStrictEqual(MALFORMED);
  });
});

// Records are plain objects, as the reading gives them, since the comparison is strict.
const PLAIN = { noNullPrototype: true } as const;
// Few numbers often, so that decisions share an event, a saved event or a source, and any other.
const NUMBER = fc.oneof(
  fc.integer({ min: 1, max: 3 }),
  fc.integer({ min: 1, max: Number.MAX_SAFE_INTEGER }),
);
const TYPE_ID = fc.oneof(fc.constant('ignore'), fc.stringMatching(/^[a-z]+(?:-[a-z]+)*$/u));
const CHOICE = fc.oneof(fc.constant('ignore' as const), fc.record({ typeId: TYPE_ID }, PLAIN));

/** Orders by the first number that differs. */
function byNumbers(left: readonly number[], right: readonly number[]): number {
  const gaps = left.map((number, index) => number - (right[index] ?? 0));
  return gaps.find((gap) => gap !== 0) ?? 0;
}

/** Lists of `item` in the order of their numbers, no two with the same ones. */
function listsOf<T>(
  item: fc.Arbitrary<T>,
  numbersOf: (value: T) => readonly number[],
): fc.Arbitrary<readonly T[]> {
  return fc
    .uniqueArray(item, { selector: (value) => numbersOf(value).join(' ') })
    .map((list) => list.toSorted((left, right) => byNumbers(numbersOf(left), numbersOf(right))));
}

const SPLIT_CHOICES = listsOf(
  fc.record({ position: NUMBER, choice: CHOICE }, PLAIN),
  ({ position }) => [position],
);
// The answer on a possible duplicate and "Distinct events" are two fields of one pair.
const ANSWERS = listsOf(
  fc.record(
    {
      position: NUMBER,
      playerEventId: NUMBER,
      answer: fc.constantFrom('same_fact', 'distinct_facts', 'keep_as_distinct'),
    },
    PLAIN,
  ),
  ({ position, playerEventId, answer }) => [
    position,
    playerEventId,
    answer === 'keep_as_distinct' ? 1 : 0,
  ],
);
const VERDICTS = listsOf(
  fc.record(
    {
      position: NUMBER,
      sourcePosition: NUMBER,
      verdict: fc.constantFrom('consistent', 'inconsistent', 'inaccessible'),
    },
    PLAIN,
  ),
  ({ position, sourcePosition }) => [position, sourcePosition],
);
// Decisions in the order that the reading gives, no two of them for one field.
const DECISIONS: fc.Arbitrary<CheckDecisions> = fc.record(
  {
    mode: fc.constantFrom('addition', 'replacement', undefined),
    splitChoices: SPLIT_CHOICES,
    answers: ANSWERS,
    declined: listsOf(NUMBER, (position) => [position]),
    verdicts: VERDICTS,
  },
  PLAIN,
);
const CONFIRMED = fc.record(
  {
    partialImport: fc.boolean(),
    canceledRequest: fc.boolean(),
    attachment: fc.boolean(),
  },
  PLAIN,
);

/** The fields that the form sends for `decisions` and the boxes of `confirmed`. */
function fieldsOf(
  decisions: CheckDecisions,
  confirmed: Readonly<Record<keyof typeof NOT_CONFIRMED, boolean>>,
): readonly Field[] {
  const boxes = ['partialImport', 'canceledRequest', 'attachment'] as const;
  return [
    ...(decisions.mode === undefined ? [] : [[PREVIEW_FIELDS.mode, decisions.mode] as const]),
    ...decisions.splitChoices.map(({ position, choice }): Field => [
      PREVIEW_FIELDS.splitChoice(position),
      choice === 'ignore' ? choice : `type:${choice.typeId}`,
    ]),
    ...decisions.answers.map(({ position, playerEventId, answer }): Field =>
      answer === 'keep_as_distinct'
        ? [PREVIEW_FIELDS.keepAsDistinct(position, playerEventId), 'on']
        : [PREVIEW_FIELDS.answer(position, playerEventId), answer],
    ),
    ...decisions.declined.map((position): Field => [PREVIEW_FIELDS.declined(position), 'on']),
    ...decisions.verdicts.map(({ position, sourcePosition, verdict }): Field => [
      PREVIEW_FIELDS.verdict(position, sourcePosition),
      verdict,
    ]),
    ...boxes.filter((box) => confirmed[box]).map((box): Field => [PREVIEW_FIELDS[box], 'on']),
  ];
}

// A form with its fields in any order, and what it was written from.
const SENT = fc.tuple(DECISIONS, CONFIRMED).chain(([decisions, confirmed]) => {
  const fields = fieldsOf(decisions, confirmed);
  return fc.record({
    decisions: fc.constant(decisions),
    confirmed: fc.constant(confirmed),
    fields: fc.shuffledSubarray([...fields], { minLength: fields.length }),
  });
});

describe('any decisions written with the names of the preview', () => {
  it('[IMP-28] [IMP-25] [IMP-26] [IMP-11] [IMP-37] [IMP-23] [IMP-07] [IMP-08] [IMP-24] are read back the same, in whatever order the form sends them', () => {
    fc.assert(
      fc.property(SENT, ({ decisions, confirmed, fields }) => {
        expect(readPreviewForm(formOf(fields))).toStrictEqual({
          ok: true,
          value: { decisions, confirmed },
        });
      }),
    );
  });
});

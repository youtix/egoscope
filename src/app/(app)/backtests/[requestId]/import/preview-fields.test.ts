import { describe, expect, it } from 'vitest';

import { PREVIEW_FIELDS, readPreviewField } from './preview-fields';

// Each field with its exact name and what the name reads back as.
const FIELDS = [
  [PREVIEW_FIELDS.mode, 'mode', { kind: 'mode' }],
  [PREVIEW_FIELDS.splitChoice(3), 'split-choice:3', { kind: 'split_choice', position: 3 }],
  [PREVIEW_FIELDS.answer(3, 41), 'answer:3:41', { kind: 'answer', position: 3, playerEventId: 41 }],
  [
    PREVIEW_FIELDS.keepAsDistinct(3, 41),
    'keep-as-distinct:3:41',
    { kind: 'keep_as_distinct', position: 3, playerEventId: 41 },
  ],
  [PREVIEW_FIELDS.declined(3), 'declined:3', { kind: 'declined', position: 3 }],
  [
    PREVIEW_FIELDS.verdict(3, 41),
    'verdict:3:41',
    { kind: 'verdict', position: 3, sourcePosition: 41 },
  ],
  [
    PREVIEW_FIELDS.partialImport,
    'partial-import',
    { kind: 'confirmation', confirmation: 'partial_import' },
  ],
  [
    PREVIEW_FIELDS.canceledRequest,
    'canceled-request',
    { kind: 'confirmation', confirmation: 'canceled_request' },
  ],
  [PREVIEW_FIELDS.attachment, 'attachment', { kind: 'confirmation', confirmation: 'attachment' }],
] as const;

describe('the names of the fields of an import preview', () => {
  it.each(FIELDS)(
    '[IMP-28] [IMP-23] writes the name %s exactly, and reads back what it stands for',
    (name, written, field) => {
      expect(name).toBe(written);
      expect(readPreviewField(name)).toStrictEqual(field);
    },
  );

  it('[IMP-28] [IMP-23] never gives one name to two fields', () => {
    const numbers = [1, 2, 11, 12, 112];
    const names = [
      ...FIELDS.map(([name]) => name).filter((name) => !name.includes(':')),
      ...numbers.flatMap((position) => [
        PREVIEW_FIELDS.splitChoice(position),
        PREVIEW_FIELDS.declined(position),
        ...numbers.flatMap((second) => [
          PREVIEW_FIELDS.answer(position, second),
          PREVIEW_FIELDS.keepAsDistinct(position, second),
          PREVIEW_FIELDS.verdict(position, second),
        ]),
      ]),
    ];

    expect(names).toHaveLength(89);
    expect(new Set(names).size).toBe(89);
  });

  it('[IMP-28] reads the largest number that is held exactly', () => {
    expect(readPreviewField('answer:1:9007199254740991')).toStrictEqual({
      kind: 'answer',
      position: 1,
      playerEventId: 9_007_199_254_740_991,
    });
  });

  it.each([
    ['an empty name', ''],
    ['a foreign name', 'text'],
    ['a foreign name with a number', 'source:3'],
    ['a foreign name with two numbers', 'source:3:41'],
    ['a name that every object has', 'constructor'],
    ['the replacement, which a dialog confirms', 'replacement'],
    ['another letter case', 'Mode'],
    ['a space', 'declined: 3'],
    ['a number where none goes', 'mode:1'],
    ['a number on a confirmation', 'partial-import:1'],
    ['no number', 'split-choice'],
    ['an empty number', 'split-choice:'],
    ['one number of two', 'answer:3'],
    ['an empty second number', 'verdict:3:'],
    ['an empty first number', 'verdict::41'],
    ['two numbers for one', 'declined:3:41'],
    ['three numbers for two', 'keep-as-distinct:3:41:5'],
    ['a refused second number for one', 'declined:3:0'],
    ['a word for a number', 'declined:three'],
    ['zero', 'declined:0'],
    ['a zero second number', 'answer:3:0'],
    ['a minus sign', 'declined:-3'],
    ['a plus sign', 'declined:+3'],
    ['a decimal', 'declined:3.5'],
    ['a whole decimal', 'declined:3.0'],
    ['a leading zero', 'declined:03'],
    ['an exponent', 'declined:1e3'],
    ['infinity', 'declined:Infinity'],
    ['an integer that no number holds exactly', 'answer:3:9007199254740993'],
    ['the first integer not held exactly', 'answer:3:9007199254740992'],
  ])('[IMP-28] [IMP-23] gives nothing for %s', (_case, name) => {
    expect(readPreviewField(name)).toBeUndefined();
  });
});

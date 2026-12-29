import { describe, expect, it } from 'vitest';

import { COVERS_MORE_FIELD, COVERS_UNION_FIELD } from './merge-fields';
import { parseContent, parseTypes } from './schema';

const TYPES = {
  survivor: { typeId: 'locker-room-rift', name: 'Locker room rift', expectedVersion: 3 },
  absorbed: [{ typeId: 'public-feud', name: 'Public feud', expectedVersion: 5 }],
};

// The merged sheet as the form sends it, a field left as its name says.
const SHEET_FIELDS = {
  name: 'Public rift',
  definition: 'A quarrel of the player.',
  inclusionCriteria: 'Two outlets report it.',
  exclusionCriteria: 'A joke.',
  datingRule: 'The day of the first article.',
  knownInAdvance: 'on',
  genericExample: 'A player answers his coach.',
  documentationDifficulty: 'hard',
  cautionNotes: '',
  coverageThresholdOutlets: '3',
  coverageThresholdDays: '2',
};
const SHEET = {
  name: 'Public rift',
  definition: 'A quarrel of the player.',
  inclusionCriteria: 'Two outlets report it.',
  exclusionCriteria: 'A joke.',
  datingRule: 'The day of the first article.',
  knownInAdvance: true,
  genericExample: 'A player answers his coach.',
  documentationDifficulty: 'hard',
  cautionNotes: '',
  isIntimateSubject: false,
  coverageThreshold: { outlets: 3, days: 2 },
};
const UNION_UNANSWERED =
  'Answer yes or no: Does the merged sheet cover at least everything that the sheets of the chosen types cover?';
const MORE_UNANSWERED =
  'Answer yes or no: Does the merged sheet also cover facts that none of these sheets covers?';

/** The fields that a test sends otherwise. */
type Changes = Readonly<Partial<Record<string, string>>>;

/** The form with the merged sheet, `fields` added or replaced, one given as `undefined` left out. */
function form(fields: Changes): FormData {
  const formData = new FormData();
  const sent: Changes = {
    ...SHEET_FIELDS,
    [COVERS_UNION_FIELD]: 'yes',
    [COVERS_MORE_FIELD]: 'no',
    ...fields,
  };
  for (const [name, value] of Object.entries(sent)) {
    if (value !== undefined) {
      formData.append(name, value);
    }
  }
  return formData;
}

describe('parseTypes', () => {
  it('[TAX-27] [CL-IHM-18] reads the types that the form sends back, each with its version', () => {
    expect(parseTypes(TYPES)).toStrictEqual(TYPES);
  });

  it.each([
    ['nothing', undefined],
    ['no surviving type', { absorbed: TYPES.absorbed }],
    ['no list of absorbed types', { survivor: TYPES.survivor }],
    ['an empty identifier', { ...TYPES, survivor: { ...TYPES.survivor, typeId: '' } }],
    [
      'an identifier that the database cannot read',
      { ...TYPES, absorbed: [{ ...TYPES.survivor, typeId: 'public\0feud' }] },
    ],
    [
      'a version that is no whole number',
      { ...TYPES, absorbed: [{ ...TYPES.survivor, expectedVersion: 1.5 }] },
    ],
    [
      'a version written as a text',
      { ...TYPES, absorbed: [{ ...TYPES.survivor, expectedVersion: '3' }] },
    ],
  ])('[TAX-27] reads no types from a state that a forged request sends with %s', (_what, sent) => {
    expect(parseTypes(sent)).toBeNull();
  });
});

describe('parseContent', () => {
  it('[TAX-27] [TAX-12] reads the merged sheet as typed and the points confirmed, in the order of the checklist', () => {
    const content = parseContent(
      form({ 'confirmed-no_real_person': 'on', 'confirmed-public_fact': 'on' }),
    );

    expect(content).toStrictEqual({
      ok: true,
      value: {
        sheet: SHEET,
        confirmed: ['public_fact', 'no_real_person'],
        coverage: { coversUnion: true, coversMore: false },
      },
    });
  });

  it('[TAX-12] [CL-TAX-20] ignores a point that is not one of a research type, whatever the form sends', () => {
    const content = parseContent(
      form({ 'confirmed-dating_schedule': 'on', 'confirmed-dating_press': 'on' }),
    );

    expect(content).toMatchObject({ ok: true, value: { confirmed: ['dating_press'] } });
  });

  it.each([
    ['yes', 'yes', { coversUnion: true, coversMore: true }],
    ['yes', 'no', { coversUnion: true, coversMore: false }],
    ['no', 'yes', { coversUnion: false, coversMore: true }],
    ['no', 'no', { coversUnion: false, coversMore: false }],
  ])(
    '[CL-TAX-08] reads the two answers independently of each other: %s to the union, %s to more',
    (union, more, coverage) => {
      expect(
        parseContent(form({ [COVERS_UNION_FIELD]: union, [COVERS_MORE_FIELD]: more })),
      ).toMatchObject({ ok: true, value: { coverage } });
    },
  );

  it.each([
    ['the union', { [COVERS_UNION_FIELD]: undefined }, { 'covers-union': UNION_UNANSWERED }],
    ['more', { [COVERS_MORE_FIELD]: undefined }, { 'covers-more': MORE_UNANSWERED }],
    ['the union, forged,', { [COVERS_UNION_FIELD]: 'on' }, { 'covers-union': UNION_UNANSWERED }],
  ])(
    '[CL-TAX-08] [CL-IHM-34] refuses the question on %s beside it when it has no answer, and takes none for a no',
    (_question, fields, errors) => {
      expect(parseContent(form(fields))).toStrictEqual({ ok: false, error: errors });
    },
  );

  it('[TAX-27] [CL-IHM-34] refuses a difficulty outside its list with the questions left without an answer, in the order of the form', () => {
    const content = parseContent(
      form({
        documentationDifficulty: 'impossible',
        [COVERS_UNION_FIELD]: undefined,
        [COVERS_MORE_FIELD]: undefined,
      }),
    );

    expect(content.ok ? [] : Object.entries(content.error)).toStrictEqual([
      ['documentationDifficulty', 'Choose one of the values in the list.'],
      ['covers-union', UNION_UNANSWERED],
      ['covers-more', MORE_UNANSWERED],
    ]);
  });
});

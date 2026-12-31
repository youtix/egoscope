import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { assertNoBettingWords } from '@/lib/wording';

import { commentErrors, DISMISSAL_FIELDS, readDismissal } from './dismissal-form-data';

const COMMENT = '  A rumor that no outlet confirms.  ';
const REASON_MISSING = 'Choose a reason for the dismissal from the list.';
const TOO_LONG =
  'The comment of the dismissal has 1,204 characters, more than the maximum of 1,000: shorten it.';
const QUOTATION_MARK = 'The comment of the dismissal contains a quotation mark («): remove it.';

/** The data of a form that sends `entries`, in their order. */
function formDataOf(entries: Readonly<Record<string, string>>): FormData {
  const formData = new FormData();
  for (const [name, value] of Object.entries(entries)) {
    formData.append(name, value);
  }
  return formData;
}

describe('DISMISSAL_FIELDS', () => {
  it('[DET-43] names the two entries of the form, the reason and the comment', () => {
    expect(DISMISSAL_FIELDS).toStrictEqual({ reason: 'reason', comment: 'comment' });
  });

  it('stands in a plain module, which a Server Action and a client component both import', () => {
    const source = readFileSync(new URL('dismissal-form-data.ts', import.meta.url), 'utf8');

    expect(source).not.toMatch(/^['"]use (client|server)['"]/mu);
  });
});

describe('readDismissal', () => {
  it.each([
    'not_an_event',
    'no_validated_type_fits',
    'old_fact',
    'non_public_or_unverifiable',
    'duplicate_of_historical_event',
  ])('[DET-43] leaves out the comment typed with the reason %s', (reason) => {
    expect(readDismissal(formDataOf({ reason, comment: COMMENT }))).toStrictEqual({
      ok: true,
      value: { reason },
    });
  });

  it('[DET-43] keeps the comment as typed with the reason other', () => {
    expect(readDismissal(formDataOf({ reason: 'other', comment: COMMENT }))).toStrictEqual({
      ok: true,
      value: { reason: 'other', comment: COMMENT },
    });
  });

  it.each([
    ['empty', { reason: 'other', comment: '' }],
    ['absent', { reason: 'other' }],
  ])('[DET-43] leaves an %s comment of the reason other for the operation to judge', (_, sent) => {
    expect(readDismissal(formDataOf(sent))).toStrictEqual({
      ok: true,
      value: { reason: 'other', comment: '' },
    });
  });

  it('[DET-43] judges no length and no character of the comment', () => {
    const comment = `« ${'a'.repeat(5000)} »`;

    expect(readDismissal(formDataOf({ reason: 'other', comment }))).toStrictEqual({
      ok: true,
      value: { reason: 'other', comment },
    });
  });

  it.each([
    ['no reason at all', {}],
    ['an empty reason', { reason: '' }],
    ['a reason outside the closed list', { reason: 'wrong_player' }],
    ['the label of a reason', { reason: 'Old fact' }],
  ])('[DET-43] refuses %s under the name of the reason', (_, sent) => {
    expect(readDismissal(formDataOf({ ...sent, comment: COMMENT }))).toStrictEqual({
      ok: false,
      error: { reason: REASON_MISSING },
    });
  });
});

describe('commentErrors', () => {
  it.each([
    ['an empty comment', 'required' as const, 'Write a comment: this reason requires one.'],
    [
      'a comment too long',
      [{ kind: 'too_long' as const, length: 1204, maxLength: 1000 }],
      TOO_LONG,
    ],
    ['a quotation mark', [{ kind: 'quotation_mark' as const, character: '«' }], QUOTATION_MARK],
    [
      'two breaches at once',
      [
        { kind: 'too_long' as const, length: 1204, maxLength: 1000 },
        { kind: 'quotation_mark' as const, character: '«' },
      ],
      `${TOO_LONG} ${QUOTATION_MARK}`,
    ],
  ])('[DET-43] says under the name of the comment what is wrong with %s', (_, problem, words) => {
    const errors = commentErrors(problem);

    expect(errors).toStrictEqual({ comment: words });
    expect(() => {
      assertNoBettingWords(words);
    }).not.toThrow();
  });
});

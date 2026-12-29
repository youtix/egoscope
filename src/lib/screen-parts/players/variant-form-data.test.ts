import { describe, expect, it } from 'vitest';

import { playerNameVariants } from '@/lib/db';

import {
  NEW_VARIANT,
  VARIANT_KINDS,
  variantErrors,
  variantField,
  variantsOf,
} from './variant-form-data';

/** A form's data that sends each of `values` under its name. */
function form(values: Readonly<Record<string, string | Blob>>): FormData {
  const formData = new FormData();
  for (const [name, value] of Object.entries(values)) {
    formData.set(name, value);
  }
  return formData;
}

// A first variant that every form sends, before the one that a test spoils.
const FIRST = { 'variant-0-kind': 'spelling', 'variant-0-text': 'Varga' };

describe('variantField', () => {
  it('[JOU-08] [JOU-09] names each field of a variant after its position in the form', () => {
    expect([
      variantField(0, 'kind'),
      variantField(0, 'text'),
      variantField(0, 'ambiguous'),
      variantField(12, 'kind'),
      variantField(12, 'text'),
      variantField(12, 'ambiguous'),
    ]).toStrictEqual([
      'variant-0-kind',
      'variant-0-text',
      'variant-0-ambiguous',
      'variant-12-kind',
      'variant-12-text',
      'variant-12-ambiguous',
    ]);
  });
});

describe('the kinds of a variant', () => {
  it('[JOU-08] are the values of the stored column, in their order', () => {
    expect(VARIANT_KINDS).toStrictEqual(playerNameVariants.kind.enumValues);
  });

  it('[JOU-08] [JOU-09] start a new variant as a blank spelling, not ambiguous', () => {
    expect(NEW_VARIANT).toStrictEqual({ kind: 'spelling', text: '', isAmbiguous: false });
  });
});

describe('variantsOf', () => {
  it('[JOU-08] [JOU-09] reads the variants in the order of their positions, each text as typed', () => {
    const variants = variantsOf(
      form({
        'variant-1-kind': 'spelling',
        'variant-1-text': 'Varga',
        'variant-0-kind': 'nickname',
        'variant-0-text': ' The  Anchor ',
        'variant-0-ambiguous': 'on',
      }),
    );

    expect(variants).toStrictEqual([
      { kind: 'nickname', text: ' The  Anchor ', isAmbiguous: true },
      { kind: 'spelling', text: 'Varga', isAmbiguous: false },
    ]);
  });

  it('[JOU-08] reads no variant from a form that sends none', () => {
    expect(variantsOf(form({ displayName: 'Ansel Varga' }))).toStrictEqual([]);
  });

  it('[JOU-09] stops at the first position that holds no text', () => {
    const variants = variantsOf(
      form({ ...FIRST, 'variant-2-kind': 'nickname', 'variant-2-text': 'Skipped' }),
    );

    expect(variants).toStrictEqual([{ kind: 'spelling', text: 'Varga', isAmbiguous: false }]);
  });

  it.each([
    ['an unknown kind', { 'variant-1-kind': 'alias', 'variant-1-text': 'Ansie' }],
    ['no kind', { 'variant-1-text': 'Ansie' }],
    [
      'a mark other than "on"',
      { 'variant-1-kind': 'nickname', 'variant-1-text': 'Ansie', 'variant-1-ambiguous': 'yes' },
    ],
    ['a file as its text', { 'variant-1-kind': 'nickname', 'variant-1-text': new Blob(['Ansie']) }],
  ])('[JOU-08] [JOU-09] refuses the whole form for a second variant with %s', (_case, second) => {
    expect(variantsOf(form({ ...FIRST, ...second }))).toBeUndefined();
  });
});

describe('variantErrors', () => {
  it('[JOU-09] [CL-JOU-13] gives the error of each refused variant under the name of its text field', () => {
    expect(
      variantErrors([
        { index: 1, problem: 'required' },
        { index: 3, problem: 'duplicate' },
      ]),
    ).toStrictEqual({
      'variant-1-text': 'Enter this name variant, or remove it.',
      'variant-3-text': 'This is already one of his names: change it or remove it.',
    });
  });

  it('[JOU-09] gives no error when no variant is refused', () => {
    expect(variantErrors([])).toStrictEqual({});
  });
});

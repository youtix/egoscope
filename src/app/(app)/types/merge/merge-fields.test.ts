import { describe, expect, it } from 'vitest';

import {
  choiceFromForm,
  COVERS_MORE_FIELD,
  COVERS_UNION_FIELD,
  SURVIVOR_FIELD,
  typeFieldName,
} from './merge-fields';

/** A form with these fields, in this order, a name given twice sent twice. */
function form(fields: readonly (readonly [string, string])[]): FormData {
  const formData = new FormData();
  for (const [name, value] of fields) {
    formData.append(name, value);
  }
  return formData;
}

describe('the fields of the merge choice', () => {
  it('[TAX-27] names the box of a type after its identifier, and the surviving type survivor', () => {
    expect(typeFieldName('public-feud')).toBe('merge-type-public-feud');
    expect(SURVIVOR_FIELD).toBe('survivor');
  });

  it('[TAX-27] reads the ticked types in the order of the form, and the surviving type', () => {
    const choice = choiceFromForm(
      form([
        [typeFieldName('public-feud'), 'on'],
        ['$ACTION_ID_0123', ''],
        [typeFieldName('locker-room-rift'), 'on'],
        [SURVIVOR_FIELD, 'locker-room-rift'],
      ]),
    );

    expect(choice).toStrictEqual({
      typeIds: ['public-feud', 'locker-room-rift'],
      survivor: 'locker-room-rift',
    });
  });

  it('[TAX-27] reads no type and no surviving type from a form that sends neither', () => {
    expect(choiceFromForm(form([['type', 'public-feud']]))).toStrictEqual({
      typeIds: [],
      survivor: undefined,
    });
  });

  it('[TAX-27] reads a surviving type sent as a file as none', () => {
    const formData = form([[typeFieldName('public-feud'), 'on']]);
    formData.append(SURVIVOR_FIELD, new Blob(['public-feud']));

    expect(choiceFromForm(formData)).toStrictEqual({
      typeIds: ['public-feud'],
      survivor: undefined,
    });
  });
});

describe('the fields of the merge save', () => {
  it('[TAX-27] [CL-TAX-08] names the two questions on the merged sheet apart', () => {
    expect([COVERS_UNION_FIELD, COVERS_MORE_FIELD]).toStrictEqual(['covers-union', 'covers-more']);
  });
});

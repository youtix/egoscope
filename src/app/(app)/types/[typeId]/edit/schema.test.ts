import { describe, expect, it } from 'vitest';

import {
  MODIFICATION_KINDS,
  parseQualification,
  QUALIFICATION_FIELD,
  SCOPE_FIELD,
  SUBSTANTIVE_CHANGE_SCOPES,
} from './schema';

/** The form of a second step that sends `fields`, by name. */
function formWith(fields: Readonly<Record<string, string>>): FormData {
  const formData = new FormData();
  for (const [name, value] of Object.entries(fields)) {
    formData.append(name, value);
  }
  return formData;
}

describe('the qualification of a modification', () => {
  it('[TAX-22] lists the two qualifications and the three scopes in the order of the form', () => {
    expect(MODIFICATION_KINDS).toStrictEqual(['formal', 'substantive']);
    expect(SUBSTANTIVE_CHANGE_SCOPES).toStrictEqual(['broadens', 'narrows', 'both']);
  });

  it('[TAX-22] reads a formal change, whatever scope the form also sends', () => {
    expect(parseQualification(formWith({ qualification: 'formal' }))).toStrictEqual({
      ok: true,
      value: { kind: 'formal' },
    });
    expect(
      parseQualification(formWith({ qualification: 'formal', scope: 'narrows' })),
    ).toStrictEqual({ ok: true, value: { kind: 'formal' } });
  });

  it.each(['broadens', 'narrows', 'both'])(
    '[TAX-22] [TAX-24] [TAX-25] reads a substantive change with its scope %s',
    (scope) => {
      expect(parseQualification(formWith({ qualification: 'substantive', scope }))).toStrictEqual({
        ok: true,
        value: { kind: 'substantive', scope },
      });
    },
  );

  it.each([[{ qualification: 'substantive' }], [{ qualification: 'substantive', scope: '' }]])(
    '[TAX-22] refuses a substantive change without its scope: %j',
    (fields) => {
      expect(parseQualification(formWith(fields))).toStrictEqual({
        ok: false,
        error: { field: SCOPE_FIELD, problem: 'required' },
      });
    },
  );

  it('[TAX-22] refuses a scope outside its list, which only a forged request sends', () => {
    expect(
      parseQualification(formWith({ qualification: 'substantive', scope: 'widens' })),
    ).toStrictEqual({ ok: false, error: { field: SCOPE_FIELD, problem: 'unknown_choice' } });
  });

  it.each([[{}], [{ qualification: '' }], [{ qualification: 'cosmetic' }]])(
    '[TAX-22] refuses a qualification left out or outside its list: %j',
    (fields) => {
      expect(parseQualification(formWith(fields))).toStrictEqual({
        ok: false,
        error: { field: QUALIFICATION_FIELD, problem: 'unknown_choice' },
      });
    },
  );
});

import { describe, expect, it } from 'vitest';

import { passwordChangeInputOf } from './form-input';

/** A form with these fields. */
function form(fields: Readonly<Record<string, string | Blob>>): FormData {
  const formData = new FormData();
  for (const [name, value] of Object.entries(fields)) {
    formData.set(name, value);
  }
  return formData;
}

describe('the input of the password form', () => {
  it('[IHM-09] reads the current password and the new one as typed, an empty one included', () => {
    const typed = form({ currentPassword: ' old  words ', newPassword: '' });

    expect(passwordChangeInputOf(typed)).toStrictEqual({
      currentPassword: ' old  words ',
      newPassword: '',
    });
  });

  it('[IHM-09] refuses a form that no screen sends: a field missing or a file', () => {
    const currentAsFile = form({
      currentPassword: new Blob(['current-heron']),
      newPassword: 'chosen-meadow',
    });
    const newAsFile = form({ currentPassword: 'current-heron', newPassword: new Blob(['chosen']) });

    expect(passwordChangeInputOf(form({ newPassword: 'chosen-meadow-violet' }))).toBeUndefined();
    expect(passwordChangeInputOf(form({ currentPassword: 'current-heron' }))).toBeUndefined();
    expect(passwordChangeInputOf(currentAsFile)).toBeUndefined();
    expect(passwordChangeInputOf(newAsFile)).toBeUndefined();
  });
});

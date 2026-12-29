import { describe, expect, it } from 'vitest';

import {
  pickedElements,
  pickField,
  PROMPT_FORM,
  tickedPositions,
  tickField,
  ticksAndPicks,
} from './schema';

/** A form that sends each of `names` ticked. */
function formWith(...names: readonly string[]): FormData {
  const form = new FormData();
  for (const name of names) {
    form.set(name, 'on');
  }
  return form;
}

describe('the fields of the exploration screen', () => {
  it('[TAX-17] reads the ticked types and the picked elements of the response form, and no other box', () => {
    const form = formWith(
      tickField(2),
      'tick-0',
      'tick-x',
      pickField(1, 'definition'),
      'pick-1-cautionNotes',
      'pick-0-name',
      'text',
      tickField(1),
    );

    expect([tickedPositions(form), pickedElements(form), ticksAndPicks(form)]).toStrictEqual([
      [2, 1],
      [{ element: 'definition', position: 1 }],
      ['tick-2', 'pick-1-definition', 'pick-1-cautionNotes', 'tick-1'],
    ]);
  });

  it('[TAX-16] reads a mode form that sends no field as general mode, on an idea, with no idea', () => {
    expect([
      PROMPT_FORM.parse({ mode: null, aim: null, idea: null }),
      PROMPT_FORM.parse({ mode: 'targeted', aim: 'public-humiliation', idea: 'An idea.' }),
    ]).toStrictEqual([
      { mode: 'general', aim: '', idea: '' },
      { mode: 'targeted', aim: 'public-humiliation', idea: 'An idea.' },
    ]);
  });
});

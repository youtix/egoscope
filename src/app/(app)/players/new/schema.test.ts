import { describe, expect, it } from 'vitest';

import { paths } from '@/lib/navigation';
import { variantField } from '@/lib/screen-parts';

import { additionOf, keptStateOf, NOTHING_SHOWN } from './schema';

import type { KeptState } from './schema';

const PAGE = paths.player('0f6c2a4e-8b1d-4c3f-9a7e-5d2b1c0e9f01');
const BASE = { displayName: 'Zeno Quarry', team: '' };

/** The form data that hold `fields`. */
function form(fields: Readonly<Record<string, string | Blob>>): FormData {
  const formData = new FormData();
  for (const [name, value] of Object.entries(fields)) {
    formData.set(name, value);
  }
  return formData;
}

describe('additionOf', () => {
  it('[JOU-08] [JOU-10] reads the name and the variants as typed, the team and the identity chosen', () => {
    const sent = form({
      displayName: ' Zeno Quarry ',
      team: '2147483647',
      identity: 'p04',
      [variantField(0, 'kind')]: 'nickname',
      [variantField(0, 'text')]: 'The Quarry',
      [variantField(0, 'ambiguous')]: 'on',
    });

    expect(additionOf(sent)).toStrictEqual({
      displayName: ' Zeno Quarry ',
      teamId: 2_147_483_647,
      sourcePlayerRef: 'p04',
      variants: [{ kind: 'nickname', text: 'The Quarry', isAmbiguous: true }],
    });
  });

  it('[JOU-10] [CL-JOU-20] reads no team before one is chosen, and no identity when none fits or none was offered', () => {
    const nothingChosen = {
      displayName: 'Zeno Quarry',
      teamId: null,
      sourcePlayerRef: null,
      variants: [],
    };

    expect(additionOf(form(BASE))).toStrictEqual(nothingChosen);
    expect(additionOf(form({ ...BASE, identity: '' }))).toStrictEqual(nothingChosen);
  });

  it('reads nothing of a form that no screen sends', () => {
    const refused = [
      form({ team: '' }),
      form({ displayName: 'Zeno Quarry' }),
      form({ ...BASE, displayName: new Blob(['Zeno']) }),
      form({ ...BASE, identity: new Blob(['p04']) }),
      form({ ...BASE, team: '012' }),
      form({ ...BASE, team: '12a' }),
      form({ ...BASE, team: '2147483648' }),
      form({ ...BASE, [variantField(0, 'kind')]: 'alias', [variantField(0, 'text')]: 'Zen' }),
    ];

    expect(refused.map((sent) => additionOf(sent))).toStrictEqual(refused.map(() => undefined));
  });
});

describe('keptStateOf', () => {
  it('[JOU-09] [JOU-10] keeps the last search and the shared names shown, and no error of the last answer', () => {
    const kept: KeptState = {
      search: {
        status: 'searched',
        choices: [{ value: 'p04', label: 'Zeno Quarry, season 2025-26' }],
        followed: [{ line: 'Zeno Quarrie, already followed as Zeno Quarrie', page: PAGE }],
      },
      sharedNames: [{ text: 'Zen', displayName: 'Zeno Quarrie', page: PAGE }],
      flagged: ['a key'],
    };

    expect(
      keptStateOf({ ...kept, message: 'Refused', errors: { team: 'Wrong' }, followedPage: PAGE }),
    ).toStrictEqual(kept);
    expect(keptStateOf({ ...kept, search: { status: 'loading' } }).search).toStrictEqual({
      status: 'loading',
    });
  });

  it('counts a state that no form holds as nothing shown', () => {
    const outside = { text: 'Zen', displayName: 'Zeno', page: 'https://example.com/players/1' };
    const refused = [
      undefined,
      null,
      'searched',
      {},
      { ...NOTHING_SHOWN, search: { status: 'searched' } },
      { ...NOTHING_SHOWN, flagged: [1] },
      { ...NOTHING_SHOWN, sharedNames: [outside] },
      { ...NOTHING_SHOWN, sharedNames: [{ ...outside, page: 7 }] },
    ];

    expect(refused.map((state) => keptStateOf(state))).toStrictEqual(
      refused.map(() => NOTHING_SHOWN),
    );
  });
});

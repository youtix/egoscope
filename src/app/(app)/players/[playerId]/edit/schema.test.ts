import { describe, expect, it } from 'vitest';

import { variantField } from '@/lib/screen-parts';

import {
  BIRTHDAYS,
  birthdayValue,
  identityInputOf,
  isPossibleBirthday,
  isSameBirthday,
  stateInputOf,
} from './schema';

const PLAYER = '0f6c2a4e-8b1d-4c3f-9a7e-5d2b1c0e9f01';
const DAYS_IN_A_LEAP_YEAR = 366;

/** A form of the identity with these fields. */
function form(fields: Readonly<Record<string, string | Blob>>): FormData {
  const formData = new FormData();
  for (const [name, value] of Object.entries(fields)) {
    formData.set(name, value);
  }
  return formData;
}

const BASE = { displayName: 'Ansel Varga', team: '', birthday: '' };

describe('the birthdays the form offers', () => {
  it('[CL-JOU-16] [CL-JOU-17] are every day and month of a leap year, 29 February included, never a year', () => {
    const isOffered = (birthday: Readonly<{ month: number; day: number }>) =>
      BIRTHDAYS.some((each) => each.month === birthday.month && each.day === birthday.day);

    expect(BIRTHDAYS).toHaveLength(DAYS_IN_A_LEAP_YEAR);
    expect([BIRTHDAYS.at(0), BIRTHDAYS.at(-1)]).toStrictEqual([
      { month: 1, day: 1 },
      { month: 12, day: 31 },
    ]);
    expect(
      [
        { month: 2, day: 29 },
        { month: 2, day: 30 },
        { month: 4, day: 31 },
      ].map((birthday) => isOffered(birthday)),
    ).toStrictEqual([true, false, false]);
    expect(BIRTHDAYS.slice(0, 2).map((birthday) => birthdayValue(birthday))).toStrictEqual([
      '01-01',
      '01-02',
    ]);
  });

  it('[CL-JOU-16] reads back each birthday it offers, and none for "Not recorded"', () => {
    const read = BIRTHDAYS.map(
      (birthday) => identityInputOf(form({ ...BASE, birthday: birthdayValue(birthday) }))?.birthday,
    );

    expect(read).toStrictEqual(BIRTHDAYS);
    expect(birthdayValue(null)).toBe('');
    expect(identityInputOf(form(BASE))?.birthday).toBeNull();
  });

  it('[CL-JOU-17] tells a day that its month has from one it never has', () => {
    const october26 = { month: 10, day: 26 };

    expect([
      isPossibleBirthday({ month: 2, day: 29 }),
      isPossibleBirthday({ month: 2, day: 30 }),
    ]).toStrictEqual([true, false]);
    expect([
      isSameBirthday(null, null),
      isSameBirthday(october26, { month: 10, day: 26 }),
      isSameBirthday(october26, { month: 10, day: 23 }),
      isSameBirthday(october26, null),
    ]).toStrictEqual([true, true, false, false]);
  });
});

describe('identityInputOf', () => {
  it('[JOU-12] [CL-JOU-20] reads his name, his variants in their order, his team and his birthday', () => {
    const input = identityInputOf(
      form({
        ...BASE,
        team: '1610612737',
        birthday: '02-30',
        [variantField(0, 'kind')]: 'nickname',
        [variantField(0, 'text')]: ' The Anchor ',
        [variantField(0, 'ambiguous')]: 'on',
        [variantField(1, 'kind')]: 'spelling',
        [variantField(1, 'text')]: 'Varga',
      }),
    );

    expect(input).toStrictEqual({
      displayName: 'Ansel Varga',
      variants: [
        { kind: 'nickname', text: ' The Anchor ', isAmbiguous: true },
        { kind: 'spelling', text: 'Varga', isAmbiguous: false },
      ],
      birthday: { month: 2, day: 30 },
      teamId: 1_610_612_737,
    });
    expect(identityInputOf(form(BASE))).toStrictEqual({
      displayName: 'Ansel Varga',
      variants: [],
      birthday: null,
      teamId: null,
    });
  });

  it('refuses a form that no screen sends', () => {
    const variant = { [variantField(0, 'kind')]: 'spelling', [variantField(0, 'text')]: 'Varga' };
    const refused = [
      form({ team: '', birthday: '' }),
      form({ ...BASE, displayName: new Blob(['Ansel']) }),
      form({ displayName: 'Ansel Varga', birthday: '' }),
      form({ displayName: 'Ansel Varga', team: '' }),
      form({ ...BASE, team: '012' }),
      form({ ...BASE, team: '12a' }),
      form({ ...BASE, team: '2147483648' }),
      form({ ...BASE, birthday: '13-01' }),
      form({ ...BASE, birthday: '00-10' }),
      form({ ...BASE, birthday: '10-32' }),
      form({ ...BASE, birthday: '10-00' }),
      form({ ...BASE, birthday: '1-05' }),
      form({ ...BASE, birthday: '2024-10-26' }),
      form({ ...BASE, ...variant, [variantField(0, 'kind')]: 'alias' }),
      form({ ...BASE, [variantField(0, 'text')]: 'Varga' }),
      form({ ...BASE, ...variant, [variantField(0, 'ambiguous')]: 'yes' }),
      form({ ...BASE, ...variant, [variantField(0, 'text')]: new Blob(['Varga']) }),
    ];

    expect(refused.map((sent) => identityInputOf(sent))).toStrictEqual(
      refused.map(() => undefined),
    );
    expect(identityInputOf(form({ ...BASE, team: '2147483647' }))?.teamId).toBe(2_147_483_647);
  });

  it('[JOU-09] stops at the first position that holds no variant text', () => {
    const input = identityInputOf(
      form({
        ...BASE,
        [variantField(0, 'kind')]: 'spelling',
        [variantField(0, 'text')]: 'Varga',
        [variantField(2, 'kind')]: 'nickname',
        [variantField(2, 'text')]: 'Skipped',
      }),
    );

    expect(input?.variants).toStrictEqual([
      { kind: 'spelling', text: 'Varga', isAmbiguous: false },
    ]);
  });
});

describe('stateInputOf', () => {
  it('[CL-IHM-18] reads the player, what the form showed of him and the birthday last previewed', () => {
    const state = {
      playerId: PLAYER,
      shown: { version: 3, birthday: { month: 10, day: 26 }, teamId: 12 },
      preview: { birthday: null, counts: { eventsAdded: 1 } },
      message: 'kept by the form',
    };

    expect(stateInputOf(state)).toStrictEqual({
      playerId: PLAYER,
      shown: { version: 3, birthday: { month: 10, day: 26 }, teamId: 12 },
      preview: { birthday: null },
    });
    expect(
      stateInputOf({ playerId: PLAYER, shown: { version: 0, birthday: null, teamId: null } }),
    ).toStrictEqual({
      playerId: PLAYER,
      shown: { version: 0, birthday: null, teamId: null },
    });
  });

  it('refuses a state that no form holds', () => {
    const shown = { version: 0, birthday: null, teamId: null };
    const refused = [
      undefined,
      { shown },
      { playerId: 'not-a-player', shown },
      { playerId: PLAYER },
      { playerId: PLAYER, shown: { ...shown, version: -1 } },
      { playerId: PLAYER, shown: { ...shown, version: 1.5 } },
      { playerId: PLAYER, shown: { ...shown, teamId: '12' } },
      { playerId: PLAYER, shown: { ...shown, birthday: { month: 10 } } },
      { playerId: PLAYER, shown, preview: {} },
    ];

    expect(refused.map((sent) => stateInputOf(sent))).toStrictEqual(refused.map(() => undefined));
  });
});

import { beforeEach, describe, expect, it, onTestFinished } from 'vitest';

import { createTestDatabase } from '@/lib/db';
import { getType } from '@/lib/taxonomy';
import { DATABASE_TEST_TIMEOUT_MS, insertCalendarType, insertEventType } from '@/lib/testing';
import { toEpochMs } from '@/lib/time';

import {
  addressChoice,
  checkChoice,
  chosenAddress,
  mergeScreen,
  refusalSentence,
} from './merge-choice';

import type { ChoiceRefusal } from './merge-choice';
import type { Database } from '@/lib/db';

// Three validated research types, created in this order, which is not that of their
// identifiers, so that the order of the taxonomy shows.
const FEUD = { id: 'public-feud', name: 'Public feud' };
const RIFT = { id: 'locker-room-rift', name: 'Locker room rift' };
const STANDOFF = { id: 'contract-standoff', name: 'Contract standoff' };
// A withdrawn type, a proposal, and the calendar-derived birthday that the factories validate.
const RUMOR = { id: 'trade-rumor', name: 'Trade rumor' };
// What the database asks of a withdrawn type: why it was withdrawn.
const WITHDRAWN = {
  status: 'withdrawn',
  withdrawalReasonKind: 'entered',
  withdrawalReason: 'Too rare to research.',
} as const;
const CLASH = { id: 'coach-clash', name: 'Coach clash' };
const BIRTHDAY = { id: 'birthday', name: "Player's birthday" };
// An identifier that names no type.
const GONE = 'vanished-type';
/** An instant of October 2026, on `day`, at which a type was created. */
const createdOn = (day: number): Date => new Date(toEpochMs(Date.UTC(2026, 9, day)));

const TOO_FEW = 'Choose two types or more to merge.';
const NO_SURVIVOR = 'Choose the surviving type among the types to merge.';
const CALENDAR_BIRTHDAY =
  "Player's birthday is derived from the calendar and takes part in no merge: choose another type.";

/** Writes the three research types, a withdrawn one, a proposal and the validated birthday. */
async function writeTypes(db: Database): Promise<void> {
  await insertEventType(db, { ...FEUD, createdAt: createdOn(1) });
  await insertEventType(db, { ...RIFT, createdAt: createdOn(2) });
  await insertEventType(db, { ...STANDOFF, createdAt: createdOn(3) });
  await insertEventType(db, { ...RUMOR, ...WITHDRAWN, createdAt: createdOn(4) });
  await insertEventType(db, { ...CLASH, status: 'proposed', createdAt: createdOn(5) });
  await insertCalendarType(db);
}

describe('addressChoice', () => {
  it('[TAX-27] tells apart the choices of two addresses by their types and their surviving type', () => {
    const choices = [
      { type: [RIFT.id, FEUD.id], survivor: RIFT.id },
      { type: [RIFT.id, FEUD.id], survivor: FEUD.id },
      { type: [RIFT.id, STANDOFF.id], survivor: RIFT.id },
      { type: [RIFT.id, FEUD.id, STANDOFF.id], survivor: RIFT.id },
      { type: [RIFT.id, FEUD.id] },
      { survivor: RIFT.id },
    ].map((params) => addressChoice(params));

    expect(new Set(choices).size).toBe(choices.length);
    expect(choices).not.toContain(undefined);
  });

  it('[TAX-27] gives one choice for the same types, wherever the surviving one stands and however often one is named', () => {
    const choice = addressChoice({ type: [RIFT.id, FEUD.id], survivor: RIFT.id });

    expect(addressChoice({ type: [FEUD.id, RIFT.id, FEUD.id], survivor: RIFT.id })).toBe(choice);
    expect(addressChoice({ type: FEUD.id, survivor: RIFT.id })).toBe(choice);
  });

  it('[TAX-27] gives none for an address that names no type', () => {
    expect(addressChoice({})).toBeUndefined();
    expect(addressChoice({ other: 'value' })).toBeUndefined();
  });
});

describe('the choice of the types to merge', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;

  beforeEach(async () => {
    const database = await createTestDatabase();
    db = database.db;
    await writeTypes(db);
    return database.close;
  }, DATABASE_TEST_TIMEOUT_MS);

  /** The refusal of `choice`, which must not hold. */
  async function refusalOf(typeIds: readonly string[], survivor?: string): Promise<ChoiceRefusal> {
    const checked = await checkChoice(db, { typeIds, survivor });
    if (checked.ok) {
      throw new Error('The choice holds.');
    }
    return checked.error;
  }

  describe('checkChoice', () => {
    it('[TAX-27] holds for two validated research types or more, the surviving type among them, each read as getType reads it', async () => {
      const checked = await checkChoice(db, {
        typeIds: [FEUD.id, RIFT.id, STANDOFF.id],
        survivor: RIFT.id,
      });

      expect(checked).toStrictEqual({
        ok: true,
        value: {
          survivor: await getType(db, RIFT.id),
          absorbed: [await getType(db, FEUD.id), await getType(db, STANDOFF.id)],
        },
      });
    });

    it('[TAX-27] counts an identifier given twice once', async () => {
      await expect(refusalOf([RIFT.id, RIFT.id], RIFT.id)).resolves.toStrictEqual({
        kind: 'too_few_types',
      });
      const checked = await checkChoice(db, {
        typeIds: [RIFT.id, FEUD.id, RIFT.id],
        survivor: RIFT.id,
      });

      expect(checked.ok && checked.value.absorbed.map((type) => type.id)).toStrictEqual([FEUD.id]);
    });

    it('[TAX-27] refuses fewer than two types, before it asks for a surviving type or reads a type', async () => {
      await expect(refusalOf([])).resolves.toStrictEqual({ kind: 'too_few_types' });
      await expect(refusalOf([GONE], GONE)).resolves.toStrictEqual({ kind: 'too_few_types' });
    });

    it('[TAX-27] refuses a choice without a surviving type, before it reads a type', async () => {
      await expect(refusalOf([RIFT.id, GONE])).resolves.toStrictEqual({ kind: 'no_survivor' });
    });

    it('[TAX-27] refuses a surviving type outside the chosen types, before it reads a type', async () => {
      await expect(refusalOf([GONE, FEUD.id], STANDOFF.id)).resolves.toStrictEqual({
        kind: 'survivor_not_chosen',
      });
    });

    it('[TAX-27] refuses an identifier that names no type', async () => {
      await expect(refusalOf([RIFT.id, GONE], RIFT.id)).resolves.toStrictEqual({
        kind: 'no_longer_exists',
        typeId: GONE,
      });
    });

    it('[TAX-27] refuses a type that is not validated, by its name and with its status', async () => {
      await expect(refusalOf([RIFT.id, RUMOR.id], RIFT.id)).resolves.toStrictEqual({
        kind: 'not_validated',
        typeId: RUMOR.id,
        name: RUMOR.name,
        status: 'withdrawn',
      });
      await expect(refusalOf([CLASH.id, RIFT.id], CLASH.id)).resolves.toStrictEqual({
        kind: 'not_validated',
        typeId: CLASH.id,
        name: CLASH.name,
        status: 'proposed',
      });
    });

    it('[CL-TAX-20] refuses a calendar-derived type, by its name, as an absorbed type or as the surviving type', async () => {
      const calendar = { kind: 'calendar_derived', typeId: BIRTHDAY.id, name: BIRTHDAY.name };

      await expect(refusalOf([RIFT.id, BIRTHDAY.id], RIFT.id)).resolves.toStrictEqual(calendar);
      await expect(refusalOf([RIFT.id, BIRTHDAY.id], BIRTHDAY.id)).resolves.toStrictEqual(calendar);
    });

    it('[TAX-27] [CL-TAX-20] judges the surviving type first, then the others in the order given', async () => {
      await expect(refusalOf([RUMOR.id, BIRTHDAY.id], BIRTHDAY.id)).resolves.toMatchObject({
        kind: 'calendar_derived',
      });
      await expect(refusalOf([RIFT.id, BIRTHDAY.id, RUMOR.id], RIFT.id)).resolves.toMatchObject({
        kind: 'calendar_derived',
      });
      await expect(refusalOf([RIFT.id, RUMOR.id, BIRTHDAY.id], RIFT.id)).resolves.toMatchObject({
        kind: 'not_validated',
      });
      await expect(refusalOf([RIFT.id, GONE, RUMOR.id], RIFT.id)).resolves.toMatchObject({
        kind: 'no_longer_exists',
      });
    });

    it('[CL-TAX-20] judges a calendar-derived type that is withdrawn as not validated', async () => {
      const database = await createTestDatabase();
      onTestFinished(database.close);
      await insertEventType(database.db, RIFT);
      await insertCalendarType(database.db, WITHDRAWN);
      const checked = await checkChoice(database.db, {
        typeIds: [RIFT.id, BIRTHDAY.id],
        survivor: RIFT.id,
      });

      expect(checked).toMatchObject({ ok: false, error: { kind: 'not_validated' } });
    });
  });

  describe('refusalSentence', () => {
    it('[TAX-27] [CL-TAX-20] says what is wrong with the choice and how to put it right, naming the type that still exists', () => {
      const refusals: readonly ChoiceRefusal[] = [
        { kind: 'too_few_types' },
        { kind: 'no_survivor' },
        { kind: 'survivor_not_chosen' },
        { kind: 'no_longer_exists', typeId: GONE },
        { kind: 'not_validated', typeId: RUMOR.id, name: RUMOR.name, status: 'withdrawn' },
        { kind: 'calendar_derived', typeId: BIRTHDAY.id, name: BIRTHDAY.name },
      ];

      expect(refusals.map((refusal) => refusalSentence(refusal))).toStrictEqual([
        TOO_FEW,
        NO_SURVIVOR,
        'The surviving type is not among the types to merge: tick it too, or choose another surviving type.',
        'One of the chosen types no longer exists: choose the types again.',
        'Trade rumor is not a validated type, so it cannot be merged: choose another type.',
        CALENDAR_BIRTHDAY,
      ]);
    });
  });

  describe('chosenAddress', () => {
    it('[TAX-27] names each chosen type once, the surviving type first, then the surviving type', async () => {
      const checked = await checkChoice(db, {
        typeIds: [FEUD.id, STANDOFF.id, RIFT.id],
        survivor: RIFT.id,
      });

      expect(checked.ok && chosenAddress(checked.value)).toBe(
        '/types/merge?type=locker-room-rift&type=public-feud&type=contract-standoff&survivor=locker-room-rift',
      );
    });
  });

  describe('mergeScreen', () => {
    const FIRST_STEP = {
      kind: 'choose',
      candidates: [FEUD, RIFT, STANDOFF],
      ticked: [],
      survivor: undefined,
      message: undefined,
    };

    it('[TAX-27] [CL-TAX-20] without a choice, offers the validated research types in the order of the taxonomy, and nothing ticked', async () => {
      await expect(mergeScreen(db, {})).resolves.toStrictEqual(FIRST_STEP);
      await expect(mergeScreen(db, { zone: 'Europe/Paris' })).resolves.toStrictEqual(FIRST_STEP);
    });

    it('[TAX-27] shows the chosen types of an address that holds, each identifier counted once', async () => {
      const screen = await mergeScreen(db, {
        type: [FEUD.id, RIFT.id, FEUD.id],
        survivor: RIFT.id,
      });

      expect(screen).toStrictEqual({
        kind: 'chosen',
        chosen: { survivor: await getType(db, RIFT.id), absorbed: [await getType(db, FEUD.id)] },
      });
    });

    it('[TAX-27] reads one type as a choice of one, and shows the first step again with its reason and that type ticked', async () => {
      await expect(mergeScreen(db, { type: RIFT.id, survivor: RIFT.id })).resolves.toStrictEqual({
        ...FIRST_STEP,
        ticked: [RIFT.id],
        survivor: RIFT.id,
        message: TOO_FEW,
      });
    });

    it('[TAX-27] reads a surviving type alone as a choice, which it refuses', async () => {
      await expect(mergeScreen(db, { survivor: RIFT.id })).resolves.toStrictEqual({
        ...FIRST_STEP,
        survivor: RIFT.id,
        message: TOO_FEW,
      });
    });

    it('[TAX-27] reads a list of surviving types as none', async () => {
      await expect(
        mergeScreen(db, { type: [RIFT.id, FEUD.id], survivor: [RIFT.id, FEUD.id] }),
      ).resolves.toStrictEqual({ ...FIRST_STEP, ticked: [RIFT.id, FEUD.id], message: NO_SURVIVOR });
    });

    it('[CL-TAX-20] refuses a forged address that names a calendar-derived type, and ticks only what it still offers', async () => {
      await expect(
        mergeScreen(db, { type: [BIRTHDAY.id, RIFT.id, GONE], survivor: BIRTHDAY.id }),
      ).resolves.toStrictEqual({ ...FIRST_STEP, ticked: [RIFT.id], message: CALENDAR_BIRTHDAY });
    });

    it('[IHM-56] [CL-TAX-20] says that no merge can be chosen with fewer than two research types to offer, and offers two', async () => {
      const database = await createTestDatabase();
      onTestFinished(database.close);
      await insertEventType(database.db, RIFT);
      await insertCalendarType(database.db);
      await insertEventType(database.db, { ...RUMOR, ...WITHDRAWN });
      const withOne = await mergeScreen(database.db, { type: [RIFT.id, BIRTHDAY.id] });
      await insertEventType(database.db, FEUD);
      const withTwo = await mergeScreen(database.db, {});

      expect(withOne).toStrictEqual({ kind: 'none_to_merge' });
      expect(withTwo).toMatchObject({ kind: 'choose', candidates: [RIFT, FEUD] });
    });
  });
});

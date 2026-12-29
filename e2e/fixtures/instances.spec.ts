import { instanceKey } from './instances';
import { expect, test } from './test';

// The per-caller scenario that the proof seeds, and the answer of the seed to an
// instance that exists already.
const OWN_PROFILED_PLAYER = 'own-profiled-player';
const CONFLICT = 409;

test.describe('the instance key', () => {
  test('is the start of the hash of the test identifier and its retry', () => {
    const testId = '0123456789abcdef0123-fedcba9876543210fedc';

    expect(instanceKey({ testId, retry: 0 })).toBe('188785e9f1');
    expect(instanceKey({ testId, retry: 1 })).toBe('27d64ff9f6');
    expect(instanceKey({ testId: '0123456789abcdef0123-fedcba9876543210fedd', retry: 0 })).toBe(
      'd97933a0b4',
    );
  });

  test("is the test's own key in its body", ({ instance }) => {
    expect(instance.key).toBe(instanceKey(test.info()));
    expect(instance.key).toMatch(/^[0-9a-f]{10}$/u);
  });
});

test.describe('an instance of its own', () => {
  test('seeds the rows of the test alone, named with its key, on the desktop and the phone alike, and only once', async ({
    instance,
    request,
  }) => {
    const written = await instance.seed(OWN_PROFILED_PLAYER);

    expect(written).toStrictEqual({
      player: {
        id: expect.any(String),
        name: `Wystan Fairlow ${instance.key}`,
        status: 'paused',
      },
      request: { id: expect.any(Number), reference: expect.stringMatching(/^REQ-\d{4}-\d{4}$/u) },
      imported: { id: expect.any(Number), sequenceNumber: expect.any(Number) },
      eventType: { id: 'media-storm', name: 'Media storm' },
      event: {
        id: expect.any(Number),
        description: `Every outlet covered the player on the same day, instance ${instance.key}.`,
        referenceDateOn: '2024-11-20',
      },
      source: {
        id: expect.any(Number),
        url: `https://news.example.com/own-profiled-player/${instance.key}`,
        outlet: 'Courtside Daily',
        title: 'A day of wide coverage',
      },
    });
    const again = await request.post('/api/test/seed', {
      data: { scenarios: [OWN_PROFILED_PLAYER], instance: instance.key },
    });
    expect(again.status()).toBe(CONFLICT);
    expect(await again.json()).toStrictEqual({
      kind: 'instance_exists',
      instance: instance.key,
      names: [OWN_PROFILED_PLAYER],
    });
  });

  test('seeds the bereavement request to do and the player to delete, each answering its own rows under the key', async ({
    instance,
  }) => {
    const bereavement = await instance.seed('own-bereavement-request-to-do');
    const toDelete = await instance.seed('own-player-to-delete');

    expect(bereavement).toStrictEqual({
      player: {
        id: expect.any(String),
        name: `Alder Pennick ${instance.key}`,
        status: 'paused',
      },
      request: {
        id: expect.any(Number),
        reference: expect.stringMatching(/^REQ-\d{4}-\d{4}$/u),
        startOn: '2023-10-24',
        endOn: '2026-11-08',
      },
      eventType: { id: 'bereavement', name: 'Death of a loved one' },
    });
    expect(toDelete.player).toStrictEqual({
      id: expect.any(String),
      name: `Corwin Tallis ${instance.key}`,
      status: 'paused',
    });
    expect(toDelete.historicalEvent.description).toBe(
      `Every outlet covered the player on the same day, instance ${instance.key}.`,
    );
    expect(toDelete.calendarEvent.description).toBe('The player plays on his birthday.');
    expect(toDelete.requestToDo.reference).not.toBe(toDelete.request.reference);
  });

  test('seeds the player with five valid cases, answering them in the order of their games', async ({
    instance,
  }) => {
    const written = await instance.seed('own-player-with-cases');

    expect(written).toStrictEqual({
      player: {
        id: expect.any(String),
        name: `Alaric Penhale ${instance.key}`,
        status: 'paused',
      },
      eventType: {
        id: `own-cases-${instance.key}`,
        name: `Type of the player with cases ${instance.key}`,
      },
      cases: ['2024-10-28', '2024-11-03', '2024-11-09', '2024-11-12', '2024-11-18'].map(
        (gameDay) => ({ id: expect.any(Number), gameDay }),
      ),
    });
  });

  test('seeds the identity of the directory that nobody follows, with its one season and its team', async ({
    instance,
  }) => {
    const written = await instance.seed('own-directory-identity');

    expect(written).toStrictEqual({
      identity: {
        sourcePlayerRef: `own-directory-identity-${instance.key}`,
        name: `Merrit Eskdale ${instance.key}`,
        season: '2023-24',
      },
      team: { id: expect.any(Number), name: 'Granite Falls Bison' },
    });
  });
});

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
      request: { id: expect.any(Number), reference: expect.stringMatching(/^REQ-2026-\d{4}$/u) },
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
});

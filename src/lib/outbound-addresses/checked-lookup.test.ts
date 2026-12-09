// Every address of these tests is only judged, never contacted: the resolver is a fake.
import { isIP } from 'node:net';

import { describe, expect, it } from 'vitest';

import { addressJudge, checkedLookup, literalAddress } from './checked-lookup';

import type { RefusedKind } from './address-rules';
import type { LookupAddress, LookupOptions } from 'node:dns';
import type { LookupFunction } from 'node:net';

// eslint-disable-next-line sonarjs/no-hardcoded-ip -- a public address of the tests, never contacted
const PUBLIC = '11.0.0.1';
// eslint-disable-next-line sonarjs/no-hardcoded-ip -- a second public address of the tests, never contacted
const OTHER_PUBLIC = '2001:4860::8';
// eslint-disable-next-line sonarjs/no-hardcoded-ip -- a private address of the tests, refused and never contacted
const PRIVATE = '10.0.0.1';
// eslint-disable-next-line sonarjs/no-hardcoded-ip -- the metadata address of a cloud host, refused and never contacted
const METADATA = '169.254.169.254';
// The loopback that a test allows for its local server.
const LOOPBACK = '127.0.0.1';
const NAME = 'news.test';

/**
 * A resolver that answers `addresses`, the whole list when asked for all of them and
 * the first otherwise, as the system's does, or `error`; and what it was asked.
 */
function resolver(addresses: readonly string[], error: NodeJS.ErrnoException | null = null) {
  // The name and the options of each call.
  const asked: Readonly<{ hostname: string; options: unknown }>[] = [];
  const resolve: LookupFunction = (hostname, options, callback) => {
    asked.push({ hostname, options });
    const [first = ''] = addresses;
    if (error !== null) {
      callback(error, '', undefined);
    } else if (options.all === true) {
      callback(
        null,
        addresses.map((address) => ({ address, family: isIP(address) })),
      );
    } else {
      callback(null, first, isIP(first));
    }
  };
  return { resolve, asked };
}

/** A resolver that answers one address instead of the list asked for. */
const toOneAddress =
  (address: string): LookupFunction =>
  (_hostname, _options, callback) => {
    callback(null, address, isIP(address));
  };

/** What the checked lookup of `resolveName` answers for `options`, judging by `judge`, and the kinds it refused. */
async function lookUp(resolveName: LookupFunction, options: LookupOptions, judge = addressJudge()) {
  /** What a lookup answered: an error, a list of addresses, or one address and its family. */
  type Answer = Readonly<{
    error: NodeJS.ErrnoException | null;
    addresses: string | readonly LookupAddress[];
    family: number | undefined;
  }>;
  const refused: RefusedKind[] = [];
  const lookup = checkedLookup(resolveName, judge, (kind) => {
    refused.push(kind);
  });
  const answer = await new Promise<Answer>((resolve) => {
    lookup(NAME, options, (error, addresses, family) => {
      resolve({ error, addresses, family });
    });
  });
  return { answer, refused };
}

const listed = (...addresses: readonly string[]): LookupAddress[] =>
  addresses.map((address) => ({ address, family: isIP(address) }));

describe('checkedLookup', () => {
  it('[TRV-66] [CL-IMP-25] answers one public address, asking the resolver once for all the addresses', async () => {
    const { resolve, asked } = resolver([PUBLIC]);

    const outcome = await lookUp(resolve, { family: 4 });

    expect(outcome).toStrictEqual({
      answer: { error: null, addresses: PUBLIC, family: 4 },
      refused: [],
    });
    expect(asked).toStrictEqual([{ hostname: NAME, options: { family: 4, all: true } }]);
  });

  it('[TRV-66] answers every public address when the connection asks for all, and the first otherwise', async () => {
    const { resolve } = resolver([PUBLIC, OTHER_PUBLIC]);

    const all = await lookUp(resolve, { all: true });
    const one = await lookUp(resolve, {});

    expect(all).toStrictEqual({
      answer: { error: null, addresses: listed(PUBLIC, OTHER_PUBLIC), family: undefined },
      refused: [],
    });
    expect(one).toStrictEqual({
      answer: { error: null, addresses: PUBLIC, family: 4 },
      refused: [],
    });
  });

  it.each([
    ['one public and one private address', [PUBLIC, PRIVATE], 'private-use'],
    ['a private address', [PRIVATE], 'private-use'],
    ['the metadata address of a cloud host, then a private one', [METADATA, PRIVATE], 'link-local'],
    [
      'a public address, then the loopback, then a private one',
      [PUBLIC, LOOPBACK, PRIVATE],
      'loopback',
    ],
  ] as const)(
    '[TRV-66] [CL-IMP-25] refuses %s, giving the kind of the first refused one',
    async (_case, addresses, kind) => {
      const { resolve } = resolver(addresses);

      for (const isAll of [true, false]) {
        const { answer, refused } = await lookUp(resolve, { all: isAll });

        expect(answer.error?.message).toBe(`The addresses of ${NAME} are refused.`);
        expect(answer.addresses).toBe('');
        expect(refused).toStrictEqual([kind]);
      }
    },
  );

  it('[TRV-66] refuses as unreadable a name that answers no address, since none could be checked', async () => {
    const { resolve } = resolver([]);

    const { answer, refused } = await lookUp(resolve, { all: true });

    expect(answer.error).toBeInstanceOf(Error);
    expect(refused).toStrictEqual(['unreadable']);
  });

  it('[TRV-66] checks the address of a resolver that answers one address instead of a list', async () => {
    const refusedPrivate = await lookUp(toOneAddress(PRIVATE), { all: true });
    const keptPublic = await lookUp(toOneAddress(PUBLIC), { all: true });

    expect(refusedPrivate.refused).toStrictEqual(['private-use']);
    expect(refusedPrivate.answer.error).toBeInstanceOf(Error);
    expect(keptPublic).toStrictEqual({
      answer: { error: null, addresses: listed(PUBLIC), family: undefined },
      refused: [],
    });
  });

  it('[TRV-66] passes an error of the resolver on unchanged, refusing nothing', async () => {
    const notFound = Object.assign(new Error(`getaddrinfo ENOTFOUND ${NAME}`), {
      code: 'ENOTFOUND',
    });
    const { resolve } = resolver([PUBLIC], notFound);

    const { answer, refused } = await lookUp(resolve, { all: true });

    expect(answer.error).toBe(notFound);
    expect(refused).toStrictEqual([]);
  });

  it('[TRV-66] lets a test allow the loopback of its local server through the judge it passes', async () => {
    const { resolve } = resolver([LOOPBACK]);

    const outcome = await lookUp(resolve, {}, addressJudge([LOOPBACK]));

    expect(outcome).toStrictEqual({
      answer: { error: null, addresses: LOOPBACK, family: 4 },
      refused: [],
    });
  });
});

describe('addressJudge', () => {
  it('[TRV-66] [CL-IMP-25] judges every address by the rules when no address is allowed', () => {
    const judge = addressJudge();

    expect(
      [PUBLIC, PRIVATE, LOOPBACK, METADATA, 'news.test'].map((address) => judge(address)),
    ).toStrictEqual(['public', 'private-use', 'loopback', 'link-local', 'unreadable']);
  });

  it('[TRV-66] judges an allowed address public, and every other one by the rules', () => {
    const judge = addressJudge([LOOPBACK]);

    expect([LOOPBACK, '127.0.0.2', PRIVATE, PUBLIC].map((address) => judge(address))).toStrictEqual(
      ['public', 'loopback', 'private-use', 'public'],
    );
  });
});

describe('literalAddress', () => {
  it.each([
    ['https://127.0.0.1:8443/feed', LOOPBACK],
    ['https://2130706433/', LOOPBACK],
    ['https://[::1]/', '::1'],
    // eslint-disable-next-line sonarjs/no-hardcoded-ip -- the metadata address of a cloud host as the parser writes it, only judged
    ['https://[::ffff:169.254.169.254]/', '::ffff:a9fe:a9fe'],
    ['https://news.test/feed', undefined],
    ['https://news.test./feed', undefined],
  ] as const)(
    '[TRV-66] [CL-IMP-25] gives the address written as the host of %s, as the URL parser writes it',
    (url, address) => {
      expect(literalAddress(new URL(url))).toBe(address);
    },
  );
});

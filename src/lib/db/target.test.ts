import { describe, expect, it } from 'vitest';

import { parseServerEnv } from '@/lib/env';

import { databaseTarget } from './target';

import type { Connection } from './target';

const POOLED = 'postgresql://app@pooled.example.invalid/egoscope?sslmode=verify-full';
const DIRECT = 'postgresql://app@direct.example.invalid/egoscope?sslmode=verify-full';
const PREVIOUS = 'postgresql://app@previous.example.invalid/egoscope?sslmode=verify-full';
const NOT_CONFIGURED = { kind: 'not-configured' };
// The values that a Lot 1 deployment requires besides its database
// (accounts-and-keys sheet), all made up.
const REST_OF_DEPLOYMENT = {
  APP_BASE_URL: 'https://egoscope.example.invalid',
  CRON_SECRET: 'k'.repeat(43),
  INITIAL_PASSWORD: 'p'.repeat(12),
  FINGERPRINT_KEY: 'k'.repeat(43),
};

/** The connection string a target reaches, or its kind when it reaches none. */
function reached(variables: Readonly<Record<string, string>>, connection: Connection): string {
  const target = databaseTarget(parseServerEnv(variables), connection);
  return target.kind === 'postgres' ? target.url.reveal() : target.kind;
}

describe('databaseTarget', () => {
  it.each(['production', 'preview', 'development'])(
    '[TRV-14] reaches Neon through the pooled URL for the application, on %s',
    (vercelEnv) => {
      const variables = {
        ...REST_OF_DEPLOYMENT,
        VERCEL_ENV: vercelEnv,
        DATABASE_URL: POOLED,
        DATABASE_URL_UNPOOLED: DIRECT,
      };

      expect(reached(variables, 'pooled')).toBe(POOLED);
    },
  );

  it('[TRV-14] reaches Neon through the direct URL for migrations and long reads', () => {
    const variables = {
      ...REST_OF_DEPLOYMENT,
      VERCEL_ENV: 'production',
      DATABASE_URL: POOLED,
      DATABASE_URL_UNPOOLED: DIRECT,
    };

    expect(reached(variables, 'direct')).toBe(DIRECT);
  });

  it('reaches Neon from outside Vercel too, whenever a URL is set', () => {
    expect(reached({ DATABASE_URL: POOLED, DATABASE_URL_UNPOOLED: DIRECT }, 'pooled')).toBe(POOLED);
  });

  it('[TRV-53] [CL-TRV-06] reaches the database that the installation leaves through its own direct URL, beside the current one or alone', () => {
    expect(
      reached(
        {
          DATABASE_URL: POOLED,
          DATABASE_URL_UNPOOLED: DIRECT,
          PREVIOUS_DATABASE_URL_UNPOOLED: PREVIOUS,
        },
        'previous',
      ),
    ).toBe(PREVIOUS);
    expect(reached({ PREVIOUS_DATABASE_URL_UNPOOLED: PREVIOUS }, 'previous')).toBe(PREVIOUS);
    expect(reached({ PREVIOUS_DATABASE_URL_UNPOOLED: PREVIOUS }, 'direct')).toBe('pglite');
  });

  it('[CL-TRV-06] is "not configured" for the previous database without its URL, and never falls back to PGlite', () => {
    expect(reached({ DATABASE_URL: POOLED, DATABASE_URL_UNPOOLED: DIRECT }, 'previous')).toBe(
      'not-configured',
    );
    expect(reached({}, 'previous')).toBe('not-configured');
  });

  it('gives no direct connection when only the pooled URL is set', () => {
    // Outside Vercel: there, a deployment without the direct URL is an invalid configuration.
    expect(reached({ DATABASE_URL: POOLED }, 'direct')).toBe('not-configured');
  });

  it.each(['preview', 'development'])(
    'is "not configured" on a Vercel %s deployment without a URL, and never falls back to PGlite',
    (vercelEnv) => {
      // The one valid configuration of a Vercel deployment without a URL: the
      // fakes switch, which refuses every credential and the production deployment.
      const env = parseServerEnv({ VERCEL_ENV: vercelEnv, EGOSCOPE_FAKES: 'all' });

      expect(env.ok).toBe(true);
      expect(databaseTarget(env, 'pooled')).toStrictEqual(NOT_CONFIGURED);
      expect(databaseTarget(env, 'direct')).toStrictEqual(NOT_CONFIGURED);
    },
  );

  it('is "not configured" on a production deployment without a URL, which the environment refuses', () => {
    const env = parseServerEnv({
      ...REST_OF_DEPLOYMENT,
      VERCEL_ENV: 'production',
      DATABASE_URL_UNPOOLED: DIRECT,
    });

    expect(databaseTarget(env, 'pooled')).toStrictEqual(NOT_CONFIGURED);
    expect(databaseTarget(env, 'direct')).toStrictEqual(NOT_CONFIGURED);
  });

  it('keeps the database of `next dev` on disk, outside Vercel without a URL', () => {
    const env = parseServerEnv({ NODE_ENV: 'development' });

    expect(databaseTarget(env, 'pooled')).toStrictEqual({ kind: 'pglite', isPersistent: true });
    expect(databaseTarget(env, 'direct')).toStrictEqual({ kind: 'pglite', isPersistent: true });
  });

  it.each([
    ['NODE_ENV=production', { NODE_ENV: 'production' }],
    ['NODE_ENV=test', { NODE_ENV: 'test' }],
    ['NODE_ENV unset', {}],
  ])(
    'keeps the database in memory with %s, so that every start is a fresh one',
    (_case, variables) => {
      const env = parseServerEnv(variables);

      expect(databaseTarget(env, 'pooled')).toStrictEqual({ kind: 'pglite', isPersistent: false });
    },
  );

  it('is "not configured" while the environment is invalid', () => {
    const env = parseServerEnv({ LOG_LEVEL: 'verbose' });

    expect(databaseTarget(env, 'pooled')).toStrictEqual(NOT_CONFIGURED);
  });
});

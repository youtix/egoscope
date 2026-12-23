// Client components import this module's barrel, so nothing behind it may reach server code.
// This suite loads the barrel as a client graph does once the type-only imports are erased,
// with each marker of server code replaced by one that throws: Vitest aliases `server-only`
// to an empty file, so that loading the barrel alone would prove nothing. It does not prove
// that the browser's graph is clean, since Vitest resolves with Node's conditions and the
// suite checks these four markers only: `next build` of a client component that imports the
// barrel is the final proof, and scripts/eslint-screen-parts.ts the early warning.
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { toEpochMs } from '@/lib/time';

import type { Route } from 'next';

const CHANGED_AT = toEpochMs(Date.UTC(2026, 10, 18, 0, 30));
/** Another address than the entry's own, which only the prop can have given. */
const elsewhere = (entryId: number): Route => `/journal?entry=${String(entryId + 100)}`;

/** The factory of a mock that refuses to load `marker`. */
const refuse = (marker: string) => (): never => {
  throw new Error(`Server code reached: ${marker}`);
};

/** The error of a marker, which Vitest gives as the cause of its own error on the mock. */
const refusalOf = (marker: string): unknown =>
  expect.objectContaining({
    cause: expect.objectContaining({ message: `Server code reached: ${marker}` }) as unknown,
  });

describe('the barrel of screen-parts, loaded with every server module refused', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.doMock(import('server-only'), refuse('server-only'));
    vi.doMock(import('next/headers'), refuse('next/headers'));
    vi.doMock(import('@/lib/db'), refuse('@/lib/db'));
    vi.doMock(import('@/lib/env'), refuse('@/lib/env'));
  });

  it('loads, and gives its parts', async () => {
    const barrel = await import('.');

    expect(barrel).toHaveProperty('AlertLine');
    expect(barrel).toHaveProperty('ParameterChange');
  });

  it('gives a parameter change that links to the address it is given', async () => {
    const { ParameterChange } = await import('.');

    const html = renderToStaticMarkup(
      createElement(ParameterChange, {
        change: { changedAt: CHANGED_AT, journalEntryId: 12 },
        zone: 'Europe/Paris',
        journalPath: elsewhere,
      }),
    );

    expect(html).toContain('href="/journal?entry=112"');
  });

  it.each([
    ['server-only', async (): Promise<unknown> => import('server-only')],
    ['next/headers', async (): Promise<unknown> => import('next/headers')],
    ['@/lib/db', async (): Promise<unknown> => import('@/lib/db')],
    ['@/lib/env', async (): Promise<unknown> => import('@/lib/env')],
  ])('refuses %s itself', async (marker, load) => {
    await expect(load()).rejects.toStrictEqual(refusalOf(marker));
  });

  it('refuses the barrel of navigation, whose first file reads the environment', async () => {
    await expect(import('@/lib/navigation')).rejects.toStrictEqual(refusalOf('@/lib/env'));
  });
});

import { describe, expect, it, vi } from 'vitest';

/** The first covered season of a server whose configuration holds `variables`, loaded afresh. */
async function serverWith(variables: Readonly<Record<string, string>>) {
  vi.resetModules();
  for (const [name, value] of Object.entries(variables)) {
    vi.stubEnv(name, value);
  }
  const { firstCoveredSeason } = await import('./first-covered-season');
  return firstCoveredSeason();
}

describe('firstCoveredSeason', () => {
  it('[CL-STA-22] [CL-STA-12] gives the service sheet’s first season, 1993-94, from the SportsDataverse adapter', async () => {
    await expect(serverWith({})).resolves.toStrictEqual({ ok: true, value: '1993-94' });
  });

  it('[CL-STA-22] gives the fake league’s first season under EGOSCOPE_FAKES', async () => {
    await expect(serverWith({ EGOSCOPE_FAKES: 'all' })).resolves.toStrictEqual({
      ok: true,
      value: '2024-25',
    });
  });

  it('answers "not configured" while the configuration is invalid', async () => {
    await expect(serverWith({ LOG_LEVEL: 'INFO' })).resolves.toStrictEqual({
      ok: false,
      error: { kind: 'not_configured' },
    });
  });
});

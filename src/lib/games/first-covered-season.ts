// The first covered season, which games owns with the coverage and the statistics source
// (module map, sections 1.2 and 2.4): the other modules read it here, never from the source.
import 'server-only';

import { err, ok } from '@/lib/result';
import { statsSource } from '@/lib/stats-source';

import type { Result } from '@/lib/result';
import type { Season } from '@/lib/stats-source';

/**
 * The first season that the statistics source covers, from which coverage is read
 * (CL-STA-22, CL-STA-12): the service sheet's first season, 1993-94 for the chosen
 * source, the fake league's first season under EGOSCOPE_FAKES, and `not_configured`
 * while the source is not. A constant of the source's adapter: it makes no request and
 * reads no database.
 */
export function firstCoveredSeason(): Result<Season, Readonly<{ kind: 'not_configured' }>> {
  const access = statsSource();
  return access.ok ? ok(access.source.firstCoveredSeason()) : err(access.error);
}

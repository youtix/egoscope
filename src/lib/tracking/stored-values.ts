// Stored column values as the read model of tracking gives them back: instants as `EpochMs`
// (CL-SUI-13), and the columns that the checks of their table make present.

import { toEpochMs } from '@/lib/time';

import type { EpochMs } from '@/lib/time';

/** A stored instant as an `EpochMs` (CL-SUI-13). */
export function instantOf(at: Date): EpochMs {
  return toEpochMs(at.getTime());
}

/** A stored instant that may be absent, as an `EpochMs` or null (CL-SUI-13, CL-SUI-19). */
export function instantOrNull(at: Date | null): EpochMs | null {
  return at === null ? null : instantOf(at);
}

/**
 * A value that the checks of its table, or the read that loaded it, make present (SUI-08,
 * CL-SUI-12): its absence is a bug, which throws.
 */
export function required<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) {
    throw new Error('A stored value is missing despite the checks of its table.');
  }
  return value;
}

import { formatInstant } from '@/lib/time';
import { TextLink } from '@/lib/ui';

import type { CalculationChange } from '@/lib/params';
import type { Route } from 'next';
import type { ReactNode } from 'react';

export type ParameterChangeProps = Readonly<{
  /** The last change of a parameter that affects the calculations. */
  change: CalculationChange;
  /** The owner's time zone, in which the date is written. */
  zone: string;
  /**
   * The address of a journal entry, `paths.journal` of `@/lib/navigation`, which the route
   * passes in: the barrel of `@/lib/navigation` carries the server-only screen guard, and
   * client components import this part's barrel.
   */
  journalPath: (entryId: number) => Route;
}>;

/**
 * The date of the last change of a calculation parameter, as the profile list and the
 * profile detail show it (SEN-37, IHM-51, CL-IHM-12): written in full in the owner's zone,
 * linked to its journal entry when it has one, the date alone otherwise.
 */
export function ParameterChange({ change, zone, journalPath }: ParameterChangeProps): ReactNode {
  const date = formatInstant(change.changedAt, zone, 'full');
  return change.journalEntryId === null ? (
    date
  ) : (
    <TextLink href={journalPath(change.journalEntryId)} label={date} />
  );
}

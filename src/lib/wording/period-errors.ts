import { sentence } from './sentence';

/** What can be wrong with a period: a date that is not written as a date, a day that does not exist, a last day before the first. */
export type PeriodErrorKind = 'malformed' | 'nonexistent' | 'before_start';

/**
 * The sentence that tells the owner what is wrong with a date of a period and how to put
 * it right (IHM-18, TRV-72): the same words on every screen that filters by a period.
 */
export function periodErrorSentence(kind: PeriodErrorKind): string {
  if (kind === 'malformed') {
    return sentence('interface.dateUnreadable');
  }
  if (kind === 'nonexistent') {
    return sentence('interface.dateNonexistent');
  }
  return sentence('interface.periodEndsBeforeStart');
}

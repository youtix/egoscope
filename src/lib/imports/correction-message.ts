// The correction message of a checked result for the research AI (IMP-21, CL-IMP-04):
// what the import hands to the composer of `@/lib/ai-exchange`. Pure, and never stored
// (06 « Ce qui n'est pas conservé »).
import 'server-only';

import { composeCorrectionMessage } from '@/lib/ai-exchange';
import { formatCount } from '@/lib/wording';

import type { PreviewEvent } from './preview-events';
import type { ReadResultOutcome } from '@/lib/ai-exchange';

/**
 * What the correction message is made from (IMP-21): the reference of the request that the
 * result was pasted for, the reading of the pasted text, and the events of its preview,
 * none for a result refused whole.
 */
type CorrectionSource = Readonly<{
  reference: string;
  reading: ReadResultOutcome;
  events: readonly PreviewEvent[];
}>;

/**
 * The correction message that the owner copies to the research AI (IMP-21, IHM-43,
 * CL-IMP-04): the errors of the reader, the paragraph of a cut answer and the refused
 * events, each source lead written with `maxSourceLeadDays`, the value of
 * `imports.maxSourceLeadDays`. Undefined when the AI has nothing to correct: an event that
 * is not refused gives no line, nor does a result that only the import refuses, for
 * another request or a player it does not find, unless its text was cut.
 */
export function correctionMessage(
  { reference, reading, events }: CorrectionSource,
  maxSourceLeadDays: number,
): string | undefined {
  const checks = events.filter((event) => event.outcome === 'refused');
  return composeCorrectionMessage(
    { reference, reading, checks },
    { writeCount: formatCount, maxSourceLeadDays },
  );
}

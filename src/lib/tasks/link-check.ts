// The link check as a scheduled task (module map §4 `link-check`; IMP-17, CL-IMP-25, TRV-30,
// TRV-41): each chunk of a run calls the check of `@/lib/imports` inside the pass's budget and
// carries the counts of the chunks so far in its cursor; the run's last chunk journals them once.
import { z } from 'zod';

import { processLinkChecks } from '@/lib/imports';
import { record } from '@/lib/journal';

import type { ChunkOutcome, TaskContext } from '@/lib/scheduler';

// What the chunks of a run have checked so far, and how many of those links were found missing.
const countsSchema = z.strictObject({
  checked: z.int().nonnegative(),
  notFound: z.int().nonnegative(),
});
type Counts = z.infer<typeof countsSchema>;

const START: Counts = { checked: 0, notFound: 0 };

const SUCCEEDED: ChunkOutcome = { kind: 'done', result: 'succeeded' };

/** The counts that `cursor` holds, the start for none. */
const countsOf = (cursor: string | null): Counts =>
  cursor === null ? START : countsSchema.parse(JSON.parse(cursor));

/**
 * Runs one chunk of the link check (module map §4 `link-check`; IMP-17, CL-IMP-25, TRV-30,
 * TRV-41): opens the links of the sources never checked, for as long as the pass's budget
 * leaves room for a probe, and adds this call's counts to those that the cursor carries. When
 * the check has nothing left, it journals one `links_checked` entry of the run with the summed
 * counts, none for a run that checked nothing, which the run's own entry says.
 */
export async function runLinkCheck(context: TaskContext): Promise<ChunkOutcome> {
  const before = countsOf(context.cursor);
  // The port stops a probe at `endsAt` by itself and nothing in a pass stops a run early, so
  // the signal is one that nothing aborts.
  const progress = await processLinkChecks(context.db, {
    endsAt: context.budget.endsAt,
    signal: new AbortController().signal,
  });
  const counts: Counts = {
    checked: before.checked + progress.checked,
    notFound: before.notFound + progress.notFound,
  };
  if (progress.kind === 'more') {
    return { kind: 'more', cursor: JSON.stringify(counts) };
  }
  if (counts.checked > 0) {
    await context.db.transaction(async (tx) =>
      record(tx, {
        messageKey: 'links_checked',
        taskRunId: context.runId,
        params: { checkedCount: counts.checked, notFoundCount: counts.notFound },
      }),
    );
  }
  return SUCCEEDED;
}

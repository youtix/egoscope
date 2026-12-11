import type { ChunkOutcome } from '@/lib/scheduler';

const FAILED: ChunkOutcome = { kind: 'done', result: 'failed' };

/**
 * The shared handler of every task whose owner has not built it yet (module map §4): the
 * registry leaves such a task out, so that it has no run, no journal entry and no "task not
 * run" (TRV-26, TRV-31). Run all the same, it ends its run as failed, never as a success
 * that did nothing.
 */
export async function notYetImplemented(): Promise<ChunkOutcome> {
  await Promise.resolve();
  return FAILED;
}

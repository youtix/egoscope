// The providers of the language model's chain for the classification queue, and the
// wake that depends on them (DET-08, DET-10, CL-DET-04).
import 'server-only';

import { providerNames } from '@/lib/language-model';
import { getParams } from '@/lib/params';
import { wakeAt } from '@/lib/wake-plan';

import { nextDueAt, RESUME_TASK } from './queue';

import type { Database, Transaction } from '@/lib/db';
import type { ProviderName } from '@/lib/language-model';

/**
 * The providers of this deployment's language-model chain, in its order: Workers AI, then
 * Groq when it is configured (DET-08), for the models of `languageModel.primaryModel` and
 * `languageModel.fallbackModel` in force. The queue counts a quota reset only for these
 * providers (DET-10, CL-DET-04). `[]` when the language model is not configured or Workers
 * AI does not know the primary model: no provider counts, so the resume interval applies
 * alone. It sends no request and writes no log line.
 */
export async function classificationChain(
  db: Database | Transaction,
): Promise<readonly ProviderName[]> {
  const params = await getParams(db);
  const names = providerNames({
    primaryModel: params.get('languageModel.primaryModel'),
    fallbackModel: params.get('languageModel.fallbackModel'),
  });
  return names.ok ? names.value : [];
}

/**
 * Pulls the wake plan after items join the queue (module map §1.9, DET-10): the
 * `classification-resume` task is woken at `nextDueAt` for the chain of
 * `classificationChain`, when an item is eligible (CL-DET-04). Inside a database pass,
 * which rewrites the plan at its end, `wakeAt` writes nothing.
 */
export async function wakeQueue(db: Database | Transaction): Promise<void> {
  const dueAt = await nextDueAt(db, await classificationChain(db));
  if (dueAt !== null) {
    await wakeAt(dueAt, RESUME_TASK);
  }
}

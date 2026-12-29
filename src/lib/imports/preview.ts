// The check of a pasted research result (IMP-02 to IMP-29, IMP-37): its preview, computed by
// `preview-compute.ts`, and the journal entry of a result refused whole.
import 'server-only';

import { record } from '@/lib/journal';
import { ok } from '@/lib/result';

import { computePreview, firstErrorOf } from './preview-compute';

import type { CheckInput, CheckRefusal } from './preview-compute';
import type { Preview } from './preview-content';
import type { TieRefusal } from './preview-tie';
import type { Database } from '@/lib/db';
import type { Result } from '@/lib/result';

export type { CheckInput, CheckRefusal } from './preview-compute';

/**
 * Journals a result refused whole (IMP-31, CL-IMP-33, DSN-11): one entry of the request,
 * with the kind of its first blocking error and the UTF-8 size of the text, nothing of
 * its content.
 */
async function journalRefusal(
  db: Database,
  { requestId, text }: CheckInput,
  refusal: TieRefusal,
): Promise<void> {
  const first = firstErrorOf(refusal);
  const sizeBytes = Buffer.byteLength(text, 'utf8');
  await db.transaction(async (tx) => {
    await record(tx, {
      messageKey: 'import_refused',
      backtestRequestId: requestId,
      params: { refusal: first.kind, sizeBytes },
    });
  });
}

/**
 * Checks a research result pasted from the request `requestId` and builds its preview
 * (IMP-02 to IMP-29, IMP-37, BKT-28, CL-IMP-17, CL-IMP-20, CL-IMP-27, CL-IMP-32, CL-IMP-33,
 * CL-IMP-36, CL-BKT-20, CA-IMP-03, CA-IMP-11, CA-IMP-16, CA-TAX-15, CA-TAX-16). A text too
 * large, unreadable or not tied to the request and its player is refused whole, with one
 * journal entry `import_refused` that holds the refusal's kind and the size. Otherwise
 * the events are checked, compared with the earlier ones and his saved historical events,
 * and counted under the mode, with the spot check drawn from the text and the digest that
 * the save compares. Nothing else is stored.
 */
export async function check(
  db: Database,
  input: CheckInput,
): Promise<Result<Preview, CheckRefusal>> {
  const computed = await computePreview(db, input);
  if (computed.ok) {
    return ok(computed.value.preview);
  }
  if (computed.error.kind === 'result_refused') {
    await journalRefusal(db, input, computed.error);
  }
  return computed;
}

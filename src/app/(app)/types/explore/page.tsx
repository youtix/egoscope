import { getDb } from '@/lib/db';
import { guardScreen, paths } from '@/lib/navigation';
import { getParam } from '@/lib/params';
import { listByStatus } from '@/lib/taxonomy';
import { GlossaryTerm, PageHeader } from '@/lib/ui';

import { generatePrompt, submitResponse } from './actions';
import { checkDrafts, discardDraftCopy, loadDraft, saveDraftCopy } from './draft-actions';
import { ModeForm } from './mode-form';

import type { ReactNode } from 'react';

/**
 * /types/explore, the exploration screen (module map section 3.3; IHM-31, TAX-16, TAX-17,
 * DSN-32): the owner's proposals to deepen, read once the session is checked, and the round
 * trip of the prompt and the response, whose forms call the route's Server Actions. A
 * server without a database is a deployment fault, which the error screen shows.
 */
export default async function ExploreNewTypesPage(): Promise<ReactNode> {
  await guardScreen(paths.exploreTypes());
  const database = await getDb();
  if (!database.ok) {
    throw new Error(`The server cannot read the types: ${database.error.kind}.`);
  }
  const groups = await listByStatus(database.db);
  return (
    <>
      <PageHeader title={<GlossaryTerm term="explorationPrompt" />} />
      <ModeForm
        proposals={groups.flatMap(({ status, types }) => (status === 'proposed' ? types : []))}
        actions={{
          generatePrompt,
          submitResponse,
          drafts: {
            check: checkDrafts,
            load: loadDraft,
            save: saveDraftCopy,
            discard: discardDraftCopy,
          },
        }}
        maxMegabytes={await getParam(database.db, 'imports.maxPastedTextMegabytes')}
        timeZone={await getParam(database.db, 'display.timeZone')}
      />
    </>
  );
}

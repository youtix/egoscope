import 'server-only';

import { getDb } from '@/lib/db';
import { instructions } from '@/lib/detection';
import { logger } from '@/lib/log';
import { DefinitionList, LongText, Notice, PageHeader } from '@/lib/ui';
import { sentence } from '@/lib/wording';

import type { ReactNode } from 'react';

/**
 * The model instructions screen (DET-23, IHM-71, IHM-63): the text of the instructions
 * that the model receives, as written with the current parameters, and their version,
 * with the sentence that they cannot be changed in the app and change only with its
 * versions (H-DET-03). It offers no field and no action. In English, whatever the
 * language of the articles (CL-DET-08). A database that cannot be read is told in words
 * (IHM-16).
 */
export async function ModelInstructions(): Promise<ReactNode> {
  const title = sentence('interface.modelInstructions');
  const database = await getDb();
  if (!database.ok) {
    logger.error('The model instructions could not be read.', { cause: database.error.kind });
    return (
      <>
        <PageHeader title={title} />
        <Notice tone="danger" message={sentence('detection.instructionsNotRead')} />
      </>
    );
  }
  const { text, version } = await instructions(database.db);
  return (
    <>
      <PageHeader title={title} description={sentence('detection.instructionsFixed')} />
      <DefinitionList
        items={[{ term: sentence('detection.instructionsVersion'), details: version }]}
      />
      <LongText label={sentence('detection.instructionsText')} text={text} />
    </>
  );
}

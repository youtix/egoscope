import { classificationChain, queueSummary } from '@/lib/detection';
import { isLotActive, paths } from '@/lib/navigation';
import { Card, DefinitionList, EmptyState, TextLink } from '@/lib/ui';
import { formatCount, sentence } from '@/lib/wording';

import { dueInstantText } from './instants';
import { statusContext } from './queries';

import type { StatusContext } from './queries';
import type { QueueSummary } from '@/lib/detection';
import type { Lot } from '@/lib/env';
import type { ReactNode } from 'react';

const LOT_2: Lot = 2;

type QueueProps = Readonly<{ queue: QueueSummary; context: StatusContext }>;

/**
 * The numbers of articles that wait and that failed, then when the queue is planned to resume
 * while one waits, or why the queue is empty (DET-11, CL-DET-04, IHM-56).
 */
function Queue({ queue, context }: QueueProps): ReactNode {
  const { eligible, failed, nextResumptionAt } = queue;
  if (eligible === 0 && failed === 0) {
    return (
      <EmptyState
        title={sentence('crossCutting.statusClassificationEmpty')}
        reason={sentence('crossCutting.statusClassificationEmptyReason')}
        headingLevel="h3"
      />
    );
  }
  return (
    <>
      <p>
        {sentence('collection.hubQueue', {
          k: formatCount(eligible),
          failed: formatCount(failed),
        })}
      </p>
      {nextResumptionAt !== null && (
        <DefinitionList
          items={[
            {
              term: sentence('crossCutting.classificationPlannedResumption'),
              details: dueInstantText(nextResumptionAt, context),
            },
          ]}
        />
      )}
    </>
  );
}

/**
 * The classification queue on the status screen while Lot 2 is active (TRV-46, DET-11): the
 * articles that wait, those that failed and the planned resumption, with a link to the queue.
 * It only reads, and at Lot 1 it shows nothing and opens no database.
 */
export async function ClassificationSection(): Promise<ReactNode> {
  if (!isLotActive(LOT_2)) {
    return null;
  }
  const context = await statusContext();
  const { db } = context;
  const queue = await queueSummary(db, await classificationChain(db));
  return (
    <Card title={sentence('interface.classificationQueue')}>
      <Queue queue={queue} context={context} />
      <TextLink
        href={paths.classificationQueue()}
        label={sentence('crossCutting.statusOpenClassificationQueue')}
      />
    </Card>
  );
}

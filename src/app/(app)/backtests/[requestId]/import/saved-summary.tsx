'use client';

import { useState } from 'react';

import { savedResult } from './saved-result';
import { ImportSummaryView } from './summary-view';

import type { ImportSummaryViewProps } from './summary-view';
import type { ReactNode } from 'react';

export type SavedSummaryProps = Omit<ImportSummaryViewProps, 'correctionText' | 'notRecordedCount'>;

/**
 * The summary of one import, which asks the memory of the tab once, when it first shows: a
 * second save of the request may be under way while it is on the screen, and asking again
 * would then take the values of that save from the summary they belong to.
 */
function RememberedSummary(props: SavedSummaryProps): ReactNode {
  const { requestId, summary } = props;
  const [saved] = useState(() => savedResult({ requestId, importId: summary.importId }));
  return (
    <ImportSummaryView
      {...props}
      correctionText={saved?.correctionText}
      notRecordedCount={saved?.notRecordedCount}
    />
  );
}

/**
 * The summary of a saved import with what only the tab that saved it still holds: the
 * correction message and the count of events not recorded as sensitive data (IMP-35,
 * IMP-37, CL-IMP-04). A summary that is merely opened, after a reload or on another device,
 * has neither.
 */
export function SavedSummary(props: SavedSummaryProps): ReactNode {
  return <RememberedSummary key={props.summary.importId} {...props} />;
}

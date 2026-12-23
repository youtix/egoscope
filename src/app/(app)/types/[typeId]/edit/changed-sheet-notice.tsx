'use client';

import { ChangedElsewhereNotice, DefinitionList } from '@/lib/ui';
import { sentence } from '@/lib/wording';

import type { CurrentSheet } from './schema';
import type { ReactNode } from 'react';

/**
 * The sheet as it now stands, changed elsewhere since the screen showed it, beside the
 * owner's kept input, which a new save applies to it (CL-IHM-18); nothing until a save
 * finds it so.
 */
export function ChangedSheetNotice({
  current,
}: Readonly<{ current: CurrentSheet | undefined }>): ReactNode {
  if (current === undefined) {
    return null;
  }
  return (
    <ChangedElsewhereNotice
      title={sentence('interface.changedElsewhereTitle')}
      message={sentence('interface.changedElsewhereMessage')}
      currentVersionTitle={sentence('interface.currentVersionTitle')}
    >
      <DefinitionList items={current.facts.map(([term, details]) => ({ term, details }))} />
    </ChangedElsewhereNotice>
  );
}

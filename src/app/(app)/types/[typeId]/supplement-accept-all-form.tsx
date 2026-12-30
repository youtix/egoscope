'use client';

import { useActionState } from 'react';

import { OnlineOnlySubmit } from '@/lib/offline';
import { SupplementAcceptAll } from '@/lib/screen-parts';

import type { SupplementState } from './supplement-actions';
import type { ReactNode } from 'react';

/** The Server Action that accepts every supplement proposed for the type `typeId`. */
export type SheetSupplementsAction = (typeId: string) => Promise<SupplementState>;

const IDLE: SupplementState = { status: 'idle' };

/**
 * The acceptance of all the supplements of the type at once (BKT-05, CL-BKT-25). The section
 * shows it while two supplements are to create, so one still there after a success tells
 * that the players left were left out (CL-BKT-10).
 */
export function SupplementAcceptAllForm({
  action,
  typeId,
}: Readonly<{ action: SheetSupplementsAction; typeId: string }>): ReactNode {
  const [state, dispatch] = useActionState(async () => action(typeId), IDLE);
  return (
    <SupplementAcceptAll
      action={dispatch}
      submit={(label) => <OnlineOnlySubmit label={label} />}
      refusal={state.status === 'failed' ? state.message : undefined}
      arePlayersLeft={state.status === 'succeeded'}
    />
  );
}

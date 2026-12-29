'use client';

import { useActionState } from 'react';

import { OnlineOnlySubmit } from '@/lib/offline';
import { Form } from '@/lib/ui';
import { sentence } from '@/lib/wording';

import type { SupplementState, SupplementTarget } from './supplement-actions';
import type { ReactNode } from 'react';

/** The Server Action that accepts one player's supplement for the type. */
export type SheetSupplementAction = (target: SupplementTarget) => Promise<SupplementState>;

const IDLE: SupplementState = { status: 'idle' };

/**
 * The acceptance of one player's supplement, the owner's own act (BKT-05, CL-BKT-25): one
 * button, unavailable offline, and the refusal of the last attempt.
 */
export function SupplementAcceptForm({
  action,
  target,
}: Readonly<{ action: SheetSupplementAction; target: SupplementTarget }>): ReactNode {
  const [state, dispatch] = useActionState(async () => action(target), IDLE);
  return (
    <Form
      action={dispatch}
      message={state.status === 'failed' ? state.message : undefined}
      errorSummaryTitle={sentence('backtests.supplementNotAccepted')}
    >
      <OnlineOnlySubmit label={sentence('backtests.acceptSupplement')} />
    </Form>
  );
}

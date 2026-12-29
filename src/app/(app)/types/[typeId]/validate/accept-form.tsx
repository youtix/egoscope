'use client';

import { useActionState } from 'react';

import { OnlineOnlySubmit } from '@/lib/offline';
import { Form } from '@/lib/ui';
import { sentence } from '@/lib/wording';

import type { AcceptanceState, AcceptanceTarget } from './schema';
import type { ReactNode } from 'react';

/** The Server Action that accepts one player's supplement for the type. */
export type AcceptAction = (
  target: AcceptanceTarget,
  previous: AcceptanceState,
  formData: FormData,
) => Promise<AcceptanceState>;

const IDLE: AcceptanceState = { status: 'idle' };

/**
 * The acceptance of one player's supplement, the owner's own act (BKT-05, CL-BKT-25): one
 * button, unavailable offline, and the refusal of the last attempt.
 */
export function AcceptForm({
  action,
  target,
}: Readonly<{ action: AcceptAction; target: AcceptanceTarget }>): ReactNode {
  const [state, dispatch] = useActionState(
    async (previous: AcceptanceState, formData: FormData) => action(target, previous, formData),
    IDLE,
  );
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

'use client';

import { OnlineOnlySubmit } from '@/lib/offline';
import { ChecklistFields } from '@/lib/screen-parts';
import { Form } from '@/lib/ui';
import { sentence } from '@/lib/wording';

import { Answer, useDecision } from './decision-dialogs';

import type { DecisionProps } from './decision-dialogs';
import type { ValidationChecklist } from '@/lib/taxonomy';
import type { ReactNode } from 'react';

type ReactivateDecisionProps = DecisionProps &
  Readonly<{
    /** The points of `checklistFor(type)`, in their order (TAX-12, CL-TAX-20). */
    points: ValidationChecklist;
  }>;

/**
 * Reactivate a type that the owner withdrew (TAX-32, CL-TAX-11): its clean-and-datable
 * checklist, confirmed again point by point, is the confirmation of the act. An unconfirmed
 * point shows its error beside its box. Offline, it is unavailable and says why (IHM-58).
 */
export function ReactivateDecision({ points, ...props }: ReactivateDecisionProps): ReactNode {
  const { state, dispatch, errors, message } = useDecision(props);
  return (
    <Form
      action={dispatch}
      errors={errors}
      message={message}
      errorSummaryTitle={sentence('taxonomy.typeNotReactivated')}
    >
      <Answer state={state} />
      <ChecklistFields prefix="" points={points} />
      <OnlineOnlySubmit label={sentence('taxonomy.reactivateType')} />
    </Form>
  );
}

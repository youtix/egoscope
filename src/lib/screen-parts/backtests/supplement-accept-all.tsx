import { Form, Notice } from '@/lib/ui';
import { sentence } from '@/lib/wording';

import type { SupplementRefusal } from '@/lib/backtests';
import type { ReactNode } from 'react';

/**
 * The sentence, for all the players, of an acceptance for all that the operation refused
 * (BKT-05, CL-BKT-10): nobody left has a career that started, or nothing is proposed any
 * longer, which also answers the refusals that name one player, since none is named here.
 */
export function allSupplementsRefusal(refusal: SupplementRefusal): string {
  return refusal === 'career_not_started'
    ? sentence('backtests.allCareersNotStarted')
    : sentence('backtests.allSupplementsNotProposed');
}

export type SupplementAcceptAllProps = Readonly<{
  /** The dispatch of the route's action, which the press of the button runs. */
  action: () => void;
  /** The submit button named `label`: `OnlineOnlySubmit`, which this module cannot import. */
  submit: (label: string) => ReactNode;
  /** Why the last acceptance was refused, a sentence of `allSupplementsRefusal` for one. */
  refusal: string | undefined;
  /** Whether the control still shows after an acceptance, which left players out. */
  arePlayersLeft: boolean;
}>;

/**
 * The acceptance of every supplement proposed for one type at once, by the owner's own act
 * (BKT-05, CL-BKT-25): one button, without a confirmation, since a request to do can be
 * canceled; the refusal of the last attempt; and why players are left after a success
 * (CL-BKT-10). The route holds the state and the action, and shows the control while at
 * least two supplements are to create.
 */
export function SupplementAcceptAll({
  action,
  submit,
  refusal,
  arePlayersLeft,
}: SupplementAcceptAllProps): ReactNode {
  return (
    <Form
      action={action}
      message={refusal}
      errorSummaryTitle={sentence('backtests.allSupplementsNotAccepted')}
    >
      {submit(sentence('backtests.acceptAllSupplements'))}
      <Notice
        tone="info"
        message={arePlayersLeft ? sentence('backtests.playersLeftOut') : undefined}
      />
    </Form>
  );
}

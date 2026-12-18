'use client';

import { useActionState } from 'react';

import { OnlineOnlySubmit } from '@/lib/offline';
import {
  ChangedElsewhereNotice,
  DefinitionList,
  Dialog,
  Form,
  FormField,
  Notice,
  Select,
} from '@/lib/ui';
import { label, sentence, valueLabel } from '@/lib/wording';

import { NO_REASON, REASON_FIELD, STATUS_REASONS } from './status-fields';

import type { StatusChangeKind, StatusState } from './status-fields';
import type { PlayerDetail } from '@/lib/players';
import type { SentenceKey } from '@/lib/wording';
import type { ReactNode } from 'react';

export type StatusDialogProps = Readonly<{
  kind: StatusChangeKind;
  /** The player's display name, which the dialog's title names. */
  playerName: string;
  /** The `row_version` of the player that the page shows (CL-IHM-18). */
  version: number;
  /** The status action of the player, bound to his identifier. */
  action: (previous: StatusState, formData: FormData) => Promise<StatusState>;
}>;

// The texts of each status change: its button, the dialog's title and description, and
// the button that confirms it (JOU-27, IHM-62).
const TEXTS = {
  pause: {
    trigger: 'players.pause',
    title: 'players.pauseTitle',
    description: 'players.pauseDescription',
    confirm: 'players.confirmPause',
  },
  withdraw: {
    trigger: 'players.withdraw',
    title: 'players.withdrawTitle',
    description: 'players.withdrawDescription',
    confirm: 'players.confirmWithdrawal',
  },
  reactivate: {
    trigger: 'players.reactivate',
    title: 'players.reactivateTitle',
    description: 'players.reactivateDescription',
    confirm: 'players.confirmReactivation',
  },
} as const satisfies Readonly<
  Record<
    StatusChangeKind,
    Readonly<Record<'trigger' | 'title' | 'description' | 'confirm', SentenceKey>>
  >
>;

/** The reasons offered, none first, then the closed list of JOU-15 (CL-JOU-12). */
const REASON_OPTIONS = [
  { value: NO_REASON, label: sentence('players.noReason') },
  ...STATUS_REASONS.map((reason) => ({
    value: reason,
    label: valueLabel('PlayerStatusChangeReason', reason),
  })),
];

/** The player as he now stands, which the notice of a change made elsewhere shows. */
function CurrentPlayer({ player }: Readonly<{ player: PlayerDetail }>): ReactNode {
  return (
    <DefinitionList
      items={[
        { term: sentence('players.name'), details: player.displayName },
        { term: sentence('players.status'), details: label('PlayerStatus', player.status) },
      ]}
    />
  );
}

/**
 * One status change of the player page, in a dialog that its button opens (JOU-27): the
 * optional reason of the closed list, none required (CL-JOU-12), and the button that
 * confirms it, unavailable offline with the reason why (IHM-58). A refused change shows
 * why, or the player as he now stands, while the dialog keeps the reason chosen
 * (CL-IHM-18).
 */
export function StatusDialog({ kind, playerName, version, action }: StatusDialogProps): ReactNode {
  const [state, dispatch] = useActionState(action, { status: 'idle', version });
  const texts = TEXTS[kind];
  return (
    <Dialog
      triggerLabel={sentence(texts.trigger)}
      title={sentence(texts.title, { player: playerName })}
      description={sentence(texts.description)}
      closeLabel={sentence('players.keepStatus')}
    >
      <Form
        action={dispatch}
        message={state.status === 'failed' ? state.message : undefined}
        errorSummaryTitle={sentence('players.statusNotChanged')}
      >
        {state.status === 'changed_elsewhere' ? (
          <ChangedElsewhereNotice
            title={sentence('interface.changedElsewhereTitle')}
            message={state.message}
            currentVersionTitle={sentence('interface.currentVersionTitle')}
          >
            <CurrentPlayer player={state.current} />
          </ChangedElsewhereNotice>
        ) : null}
        {state.status === 'succeeded' ? <Notice tone="success" message={state.message} /> : null}
        <FormField
          name={REASON_FIELD}
          label={sentence('players.reason')}
          hint={sentence('players.reasonHint')}
        >
          <Select options={REASON_OPTIONS} defaultValue={NO_REASON} />
        </FormField>
        <OnlineOnlySubmit label={sentence(texts.confirm)} />
      </Form>
    </Dialog>
  );
}

'use client';

import { useActionState } from 'react';

import { useOnlineStatus } from '@/lib/offline';
import { ConfirmDialog, Form, Notice } from '@/lib/ui';
import { sentence } from '@/lib/wording';

import { UNLINK_IDLE } from './link-section-state';

import type { UnlinkState } from './link-section-state';
import type { ReactNode } from 'react';

export type UnlinkFormProps = Readonly<{
  /** The unlinking's Server Action. */
  action: (previous: UnlinkState, formData: FormData) => Promise<UnlinkState>;
  /** Whether there is something to unlink: a linked chat, a code that waits or a broken link. */
  isOffered: boolean;
}>;

/**
 * "Unlink" of the Telegram link, after a confirmation that says what follows (TEL-30,
 * CL-TEL-20), unavailable offline with its reason (IHM-58). The form stays where it is when
 * there is nothing left to unlink, so that it can tell the outcome of the unlinking, which the
 * refresh that removes the button would otherwise take away. A refusal shows only while the
 * button is there to try again.
 */
export function UnlinkForm({ action, isOffered }: UnlinkFormProps): ReactNode {
  const [state, dispatch] = useActionState(action, UNLINK_IDLE);
  const isOffline = useOnlineStatus() === 'offline';
  return (
    <Form
      action={dispatch}
      message={isOffered ? state.message : undefined}
      errorSummaryTitle={sentence('interface.telegramNotUnlinked')}
    >
      <Notice tone="success" message={isOffered ? undefined : state.notice} />
      {isOffered && (
        <ConfirmDialog
          triggerLabel={sentence('interface.unlinkTelegram')}
          variant="danger"
          title={sentence('interface.unlinkTelegramTitle')}
          description={sentence('interface.unlinkTelegramDescription')}
          confirmLabel={sentence('interface.unlinkTelegramConfirm')}
          cancelLabel={sentence('interface.keepTelegramLink')}
          {...(isOffline && { disabledReason: sentence('interface.unavailableOffline') })}
        />
      )}
    </Form>
  );
}

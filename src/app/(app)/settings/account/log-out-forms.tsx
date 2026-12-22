'use client';

import { useActionState, useEffect, useState } from 'react';

import { hasUnsentDeviceDrafts, watchDeviceDrafts } from '@/lib/device-drafts';
import { clearDeviceData, OnlineOnlySubmit, useOnlineStatus } from '@/lib/offline';
import { ConfirmDialog, Form } from '@/lib/ui';
import { sentence } from '@/lib/wording';

import { NOTHING_SENT } from './form-input';

import type { LogOutState } from './form-input';
import type { ReactNode } from 'react';

/** A logout's Server Action. */
type LogOutAction = (previous: LogOutState, formData: FormData) => Promise<LogOutState>;

export type LogOutFormsProps = Readonly<{
  /** "Log out": ends this device's session. */
  thisDevice: LogOutAction;
  /** "Log out of all devices": ends every session. */
  allDevices: LogOutAction;
}>;

type LogOutFormProps = Readonly<{
  action: LogOutAction;
  label: string;
  /** The question of the warning, before a logout that would erase a draft not yet sent. */
  title: string;
  hasUnsentDraft: boolean;
}>;

/**
 * What the device holds of its drafts for a logout: whether one has not reached the server
 * yet, which the logout would erase; read on the device, and again at each change of its
 * drafts, in this tab or another (CL-IHM-10).
 */
function useDraftCheck(): Readonly<{ hasUnsentDraft: boolean }> {
  const [hasUnsentDraft, setHasUnsentDraft] = useState(false);
  useEffect(() => {
    const look = async () => {
      setHasUnsentDraft(await hasUnsentDeviceDrafts());
    };
    const stopWatching = watchDeviceDrafts(() => {
      void look();
    });
    void look();
    return stopWatching;
  }, []);
  return { hasUnsentDraft };
}

/**
 * Once the server has ended the session, erases this device's data, its copies of screens,
 * its drafts and its storage, then loads `address`, the login page, as a new document, after
 * which Home opens (IHM-08, CL-IHM-06, CL-IHM-10): the logout removed the device's cookie, so
 * the login page's erase step would find no session to erase for.
 */
function useLeave(address: LogOutState['reloadAt']): void {
  useEffect(() => {
    const leave = async (to: string) => {
      await clearDeviceData();
      globalThis.location.replace(to);
    };
    if (address !== undefined) {
      void leave(address);
    }
  }, [address]);
}

/**
 * One logout: its button, or, while the device holds a draft not yet sent to the server, a
 * confirmation that warns that the draft would be erased and that a draft already on the
 * server stays retrievable from its request (IHM-08, CL-IHM-10). Offline, either is
 * unavailable and says why: ending a session is the server's act (IHM-57).
 */
function LogOutForm({ action, label, title, hasUnsentDraft }: LogOutFormProps): ReactNode {
  const [state, dispatch] = useActionState(action, NOTHING_SENT);
  const isOffline = useOnlineStatus() === 'offline';
  useLeave(state.reloadAt);
  return (
    <Form
      action={dispatch}
      message={state.message}
      errorSummaryTitle={sentence('interface.stillLoggedIn')}
    >
      {hasUnsentDraft ? (
        <ConfirmDialog
          triggerLabel={label}
          variant="danger"
          title={title}
          description={sentence('interface.unsentDraftWarning')}
          confirmLabel={sentence('interface.eraseDraftAndLogOut')}
          cancelLabel={sentence('interface.stayLoggedIn')}
          {...(isOffline && { disabledReason: sentence('interface.unavailableOffline') })}
        />
      ) : (
        <OnlineOnlySubmit label={label} />
      )}
    </Form>
  );
}

/**
 * "Log out" and "Log out of all devices" of the account settings (IHM-08, TRV-62): each ends
 * its sessions on the server, then this device erases its data and opens the login page.
 */
export function LogOutForms({ thisDevice, allDevices }: LogOutFormsProps): ReactNode {
  const { hasUnsentDraft } = useDraftCheck();
  return (
    <>
      <LogOutForm
        action={thisDevice}
        label={sentence('interface.logOut')}
        title={sentence('interface.logOutTitle')}
        hasUnsentDraft={hasUnsentDraft}
      />
      <LogOutForm
        action={allDevices}
        label={sentence('interface.logOutEverywhere')}
        title={sentence('interface.logOutEverywhereTitle')}
        hasUnsentDraft={hasUnsentDraft}
      />
    </>
  );
}

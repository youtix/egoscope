'use client';

import { useActionState, useEffect } from 'react';

import { OnlineOnlySubmit } from '@/lib/offline';
import { Banner, ChangedElsewhereNotice, Form, LinkButton } from '@/lib/ui';
import { sentence } from '@/lib/wording';

import { hideInProgressBannerAction } from './in-progress-banner-actions';

import type { HideBannerState } from './in-progress-banner-actions';
import type { Route } from 'next';
import type { ReactNode } from 'react';

export type InProgressBannerViewProps = Readonly<{
  /** What the banner says, written in full. */
  message: string;
  /** The import screen of the request in progress, where its result is pasted. */
  pasteResultHref: Route<`/backtests/${string}/import`>;
}>;

/**
 * Loads the login page at `address` as a new document, once the action gives one: the
 * session of this device has ended, and the device erases its data on the way in, which a
 * redirect inside the document of the form would not let it do (IHM-08, CL-IHM-10).
 */
function useReload(address: HideBannerState['reloadAt']): void {
  useEffect(() => {
    if (address !== undefined) {
      globalThis.location.replace(address);
    }
  }, [address]);
}

/**
 * The banner of a backtest in progress with its two actions (IHM-40): "Paste result", which
 * opens the import of the request, and "Later", which hides the banner on every device and
 * waits while the device is offline, saying why (IHM-58). When another save of the interface
 * settings slipped in, the notice of CL-IHM-18 shows the setting as it now stands, and
 * "Later" can be pressed again.
 */
export function InProgressBannerView({
  message,
  pasteResultHref,
}: InProgressBannerViewProps): ReactNode {
  const [state, dispatch] = useActionState(hideInProgressBannerAction, {});
  useReload(state.reloadAt);
  return (
    <div className="flex flex-col gap-3">
      <Banner
        message={message}
        actions={
          <>
            <LinkButton
              href={pasteResultHref}
              label={sentence('backtests.pasteResult')}
              variant="primary"
            />
            <Form
              action={dispatch}
              message={state.message}
              errorSummaryTitle={sentence('backtests.bannerNotHidden')}
            >
              <OnlineOnlySubmit label={sentence('backtests.later')} />
            </Form>
          </>
        }
      />
      {state.currentVersion !== undefined && (
        <ChangedElsewhereNotice
          title={sentence('interface.changedElsewhereTitle')}
          message={sentence('interface.changedElsewhereMessage')}
          currentVersionTitle={sentence('interface.currentVersionTitle')}
        >
          {state.currentVersion}
        </ChangedElsewhereNotice>
      )}
    </div>
  );
}

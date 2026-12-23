'use client';

import { useActionState } from 'react';

import { OnlineOnlySubmit } from '@/lib/offline';
import { ChangedElsewhereNotice, Form, LinkButton, Notice } from '@/lib/ui';
import { sentence } from '@/lib/wording';

import type { ReopenGuideState } from './actions';
import type { Route } from 'next';
import type { ReactNode } from 'react';

export type ReopenGuideProps = Readonly<{
  /** Whether the guide is hidden now, which is the only time it can be reopened. */
  isHidden: boolean;
  /** The version of the interface settings that the screen shows, which "Reopen the guide" sends back (CL-IHM-18). */
  version: number;
  /** Where "Go to Home" leads once the guide is reopened. */
  homeHref: Route;
  /** The Server Action that reopens the guide, given the version the screen showed. */
  reopen: (expectedVersion: number) => Promise<ReopenGuideState>;
}>;

const NOTHING_YET: ReopenGuideState = {};

/**
 * "Reopen the guide" (IHM-53): disabled with its reason while the guide shows, so that no save
 * moves the version for nothing. When the settings changed meanwhile, the save is refused with
 * the notice of CL-IHM-18, and the next one carries the version that the refusal gave; the refusal
 * also says whether the guide is hidden now, which decides whether the button stays available.
 */
export function ReopenGuide({ isHidden, version, homeHref, reopen }: ReopenGuideProps): ReactNode {
  const [state, dispatch] = useActionState(
    async (previous: ReopenGuideState) => reopen(previous.changed?.version ?? version),
    NOTHING_YET,
  );
  // A refusal says whether the guide is hidden now, which the screen's own read no longer does.
  const isHiddenNow = state.changed?.hidden ?? isHidden;
  return (
    <Form
      action={dispatch}
      message={state.message}
      errorSummaryTitle={sentence('interface.helpGuideNotReopened')}
    >
      {state.changed !== undefined && (
        <ChangedElsewhereNotice
          title={sentence('interface.changedElsewhereTitle')}
          message={sentence('interface.changedElsewhereMessage')}
          currentVersionTitle={sentence('interface.currentVersionTitle')}
        >
          <p>
            {sentence(
              state.changed.hidden ? 'interface.guideNowHidden' : 'interface.guideStillShown',
            )}
          </p>
        </ChangedElsewhereNotice>
      )}
      {state.reopened === true && (
        <>
          <Notice tone="success" message={sentence('interface.helpGuideReopened')} />
          <div>
            <LinkButton href={homeHref} label={sentence('interface.goToHome')} />
          </div>
        </>
      )}
      <div>
        <OnlineOnlySubmit
          label={sentence('interface.helpReopenGuide')}
          {...(!isHiddenNow && { disabledReason: sentence('interface.helpGuideAlreadyShown') })}
        />
      </div>
    </Form>
  );
}

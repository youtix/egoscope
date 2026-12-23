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

/** The version of the interface settings that the last answer of the action wrote or found. */
function answeredVersion(state: ReopenGuideState): number | undefined {
  return state.changed?.version ?? state.reopened?.version;
}

/**
 * "Reopen the guide" (IHM-53): disabled with its reason while the guide shows, so that no save
 * moves the version for nothing. When the settings changed meanwhile, the save is refused with
 * the notice of CL-IHM-18. The answer of a save, refused or not, says whether the guide is hidden
 * and at which version, but the screen is read again while the form keeps that answer (IHM-04):
 * the newer of the two decides what shows and which version the next save carries.
 */
export function ReopenGuide({ isHidden, version, homeHref, reopen }: ReopenGuideProps): ReactNode {
  const [state, dispatch] = useActionState(
    // A row's version only grows: the higher of the two is the newer read.
    async (previous: ReopenGuideState) =>
      reopen(Math.max(version, answeredVersion(previous) ?? version)),
    NOTHING_YET,
  );
  // An answer older than what the screen now reads says nothing true any more.
  const answer = (answeredVersion(state) ?? version) < version ? NOTHING_YET : state;
  const isHiddenNow = answer.changed?.hidden ?? (answer.reopened === undefined && isHidden);
  return (
    <Form
      action={dispatch}
      message={state.message}
      errorSummaryTitle={sentence('interface.helpGuideNotReopened')}
    >
      {answer.changed !== undefined && (
        <ChangedElsewhereNotice
          title={sentence('interface.changedElsewhereTitle')}
          message={sentence('interface.changedElsewhereMessage')}
          currentVersionTitle={sentence('interface.currentVersionTitle')}
        >
          <p>
            {sentence(
              answer.changed.hidden ? 'interface.guideNowHidden' : 'interface.guideStillShown',
            )}
          </p>
        </ChangedElsewhereNotice>
      )}
      {answer.reopened !== undefined && (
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

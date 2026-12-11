'use client';

import { useActionState, useSyncExternalStore } from 'react';

import { OnlineOnlySubmit } from '@/lib/offline';
import { Button, ChangedElsewhereNotice, Form, LinkButton, StatusPill } from '@/lib/ui';
import { sentence } from '@/lib/wording';

import type { HideGuideState } from './first-launch-actions';
import type { GuideStep } from './first-launch-steps';
import type { ReactNode } from 'react';

export type FirstLaunchGuideProps = Readonly<{
  steps: readonly GuideStep[];
  /** The version of the interface settings that the screen shows, which "Hide the guide" sends back (CL-IHM-18). */
  version: number;
  /** The Server Action that hides the guide, given the version the screen showed. */
  hide: (expectedVersion: number) => Promise<HideGuideState>;
}>;

// The media query of an app opened from the phone's home screen, the one that installing gives.
const STANDALONE = '(display-mode: standalone)';
const NOTHING_YET: HideGuideState = {};

function onStandaloneChange(notify: () => void): () => void {
  const query = globalThis.matchMedia(STANDALONE);
  query.addEventListener('change', notify);
  return () => {
    query.removeEventListener('change', notify);
  };
}

/** Whether this device runs the app installed, which no stored data can tell (IHM-53). */
function useIsInstalled(): boolean {
  return useSyncExternalStore(
    onStandaloneChange,
    () => globalThis.matchMedia(STANDALONE).matches,
    () => false,
  );
}

/** One step: its state, always written, and the way to its screen, or why there is none yet (IHM-53, IHM-61). */
function StepItem({
  step,
  isInstalled,
}: Readonly<{ step: GuideStep; isInstalled: boolean }>): ReactNode {
  const isDone = step.done ?? isInstalled;
  return (
    <li className="flex flex-wrap items-start gap-3">
      <StatusPill
        label={sentence(isDone ? 'interface.guideStepDone' : 'interface.guideStepToDo')}
        tone={isDone ? 'success' : 'neutral'}
      />
      {step.access.kind === 'open' ? (
        <LinkButton href={step.access.href} label={step.label} />
      ) : (
        <Button label={step.label} disabledReason={step.access.reason} />
      )}
    </li>
  );
}

/**
 * The steps of the getting-started guide, which check themselves from stored data and,
 * for the installation, from this device, and "Hide the guide" (IHM-53, CA-IHM-13). When
 * the settings changed meanwhile, the save is refused with the notice of CL-IHM-18, and the
 * next one carries the version that the refusal gave.
 */
export function FirstLaunchGuide({ steps, version, hide }: FirstLaunchGuideProps): ReactNode {
  const isInstalled = useIsInstalled();
  const [state, dispatch] = useActionState(
    async (previous: HideGuideState) => hide(previous.changed?.version ?? version),
    NOTHING_YET,
  );
  return (
    <>
      <ol className="flex flex-col gap-3">
        {steps.map((step) => (
          <StepItem key={step.key} step={step} isInstalled={isInstalled} />
        ))}
      </ol>
      <Form
        action={dispatch}
        message={state.message}
        errorSummaryTitle={sentence('interface.guideNotHidden')}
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
        <div>
          <OnlineOnlySubmit label={sentence('interface.hideGuide')} />
        </div>
      </Form>
    </>
  );
}

'use client';

import { useEffect, useEffectEvent, useState, useSyncExternalStore } from 'react';

import { hasUnsentDeviceDrafts, watchDeviceDrafts } from '@/lib/device-drafts';
import { Banner, Button } from '@/lib/ui';
import { sentence } from '@/lib/wording';

import { deviceMode } from './online-status';
import { registerServiceWorker } from './register';
import { reloadPage } from './reload';
import { hasServerNewVersion, watchServerReach, watchServerVersion } from './server-contact';
import { applyNewVersion, hasNewVersion, watchForNewVersion } from './update';

import type { ReactNode } from 'react';

/** The app's worker, null where the browser runs none, and whether a new version waits beside it. */
type WorkerVersion = Readonly<{ registration: ServiceWorkerRegistration | null; hasNew: boolean }>;

/** The worker's registration and its new version, once the registration settles (IHM-03). */
function useWorkerVersion(): WorkerVersion | undefined {
  const [worker, setWorker] = useState<WorkerVersion>();
  useEffect(() => {
    let isMounted = true;
    let stop: (() => void) | undefined;
    const watch = async () => {
      const result = await registerServiceWorker();
      if (!isMounted) {
        return;
      }
      if (!result.ok) {
        setWorker({ registration: null, hasNew: false });
        return;
      }
      const { registration } = result;
      const changed = () => {
        setWorker({ registration, hasNew: hasNewVersion(registration) });
      };
      stop = watchForNewVersion(registration, changed);
      changed();
    };
    void watch();
    return () => {
      isMounted = false;
      stop?.();
    };
  }, []);
  return worker;
}

/** Whether a new version is ready: the worker's, or the server's build where no worker runs. */
function isAvailable(worker: WorkerVersion | undefined, isServerBuildNew: boolean): boolean {
  if (worker === undefined) {
    return false;
  }
  return worker.registration === null ? isServerBuildNew : worker.hasNew;
}

/**
 * The banner of a new version of the app (IHM-03): it offers to reload, and the reload
 * waits while the device holds a draft not yet saved on the server, so that no draft is
 * lost, and goes on by itself once the draft is saved: while the device is online, the
 * banner looks on the device again at each change of its drafts, made in this tab or in
 * another, and as the device or the server comes back, never on a timer. The new version is the worker that waits beside the
 * running one, or, where the browser runs no worker, another build than the server ran at
 * the first contact of the page. Home shows it in its system banners, every other screen in
 * the app-wide device pieces.
 */
export function UpdateBanner(): ReactNode {
  const worker = useWorkerVersion();
  const isServerBuildNew = useSyncExternalStore(
    watchServerVersion,
    hasServerNewVersion,
    () => false,
  );
  const [waiting, setWaiting] = useState(false);

  const reload = async (): Promise<void> => {
    if (await hasUnsentDeviceDrafts()) {
      setWaiting(true);
      return;
    }
    setWaiting(false);
    const registration = worker?.registration ?? null;
    const applied = registration === null ? { ok: true } : await applyNewVersion(registration);
    if (applied.ok) {
      reloadPage();
    }
  };
  const retry = useEffectEvent(() => {
    // Offline, the draft cannot reach the server, and a reload without a worker would fail.
    if (deviceMode() === 'online') {
      void reload();
    }
  });

  useEffect(() => {
    if (!waiting) {
      return;
    }
    // At each change of the drafts, and as the device comes back online, for a draft saved
    // meanwhile; the banner asks the server nothing.
    const lookAgain = () => {
      retry();
    };
    const stopWatchingDrafts = watchDeviceDrafts(lookAgain);
    const stopWatchingServer = watchServerReach(lookAgain);
    globalThis.addEventListener('online', lookAgain);
    // Once more now that the watches are in place, for a draft saved after the look that
    // made the reload wait and before they began: its change reached no watch.
    lookAgain();
    return () => {
      stopWatchingDrafts();
      stopWatchingServer();
      globalThis.removeEventListener('online', lookAgain);
    };
  }, [waiting]);

  if (!isAvailable(worker, isServerBuildNew)) {
    return null;
  }
  return (
    <Banner
      message={sentence('interface.newVersionAvailable')}
      actions={
        <Button
          label={sentence('interface.reloadApp')}
          variant="primary"
          {...(waiting && { disabledReason: sentence('interface.reloadWaitsForDraft') })}
          onClick={() => {
            void reload();
          }}
        />
      }
    />
  );
}

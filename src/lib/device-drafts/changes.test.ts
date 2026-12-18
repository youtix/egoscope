import { IDBFactory } from 'fake-indexeddb';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { toEpochMs } from '@/lib/time';

import { watchDeviceDrafts } from './changes';
import { draftKey } from './draft-target';
import { clearDeviceDrafts, deleteCopy, putCopy } from './store';

import type { DraftTarget } from './draft-target';
import type { DeviceCopy } from './store';

const IMPORT: DraftTarget = { kind: 'research_result', requestId: 1 };
const COPY: DeviceCopy = {
  key: draftKey(IMPORT),
  target: IMPORT,
  text: 'Pasted text.',
  updatedAt: toEpochMs(Date.UTC(2026, 10, 20)),
  sent: false,
  withdrawnEventCount: 0,
  status: 'kept',
};

/** A watcher of the drafts, stopped when the test ends, and the calls it received. */
function watching() {
  const changes = vi.fn<() => void>();
  onTestFinished(watchDeviceDrafts(changes));
  return changes;
}

describe('watchDeviceDrafts', () => {
  beforeEach(() => {
    vi.stubGlobal('indexedDB', new IDBFactory());
    return () => {
      vi.unstubAllGlobals();
    };
  });

  it('[IHM-03] [IHM-42] tells after each write, deletion and erasure of the device copies', async () => {
    const changes = watching();

    await putCopy(COPY);
    await vi.waitFor(() => {
      expect(changes).toHaveBeenCalledOnce();
    });
    await deleteCopy(COPY.key);
    await vi.waitFor(() => {
      expect(changes).toHaveBeenCalledTimes(2);
    });
    await clearDeviceDrafts();
    await vi.waitFor(() => {
      expect(changes).toHaveBeenCalledTimes(3);
    });
  });

  it('[IHM-03] tells of a write that another tab of the app makes on the device', async () => {
    const changes = watching();
    // Another tab: modules of its own, the device's databases and channels shared.
    vi.resetModules();
    const otherTab = await import('./store');

    await otherTab.putCopy(COPY);

    await vi.waitFor(() => {
      expect(changes).toHaveBeenCalledOnce();
    });
  });

  it('[IHM-03] stops telling once asked', async () => {
    const stopped = vi.fn<() => void>();
    const stop = watchDeviceDrafts(stopped);
    const changes = watching();

    await putCopy(COPY);
    await vi.waitFor(() => {
      expect([stopped, changes].map((watcher) => watcher.mock.calls.length)).toStrictEqual([1, 1]);
    });
    stop();
    await deleteCopy(COPY.key);
    await putCopy(COPY);
    await vi.waitFor(() => {
      expect(changes).toHaveBeenCalledTimes(3);
    });

    expect(stopped).toHaveBeenCalledOnce();
  });
});

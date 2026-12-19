// The changes of the device copies of drafts, announced to every tab of the app on the
// device, this one included: IndexedDB tells no tab that another one wrote (IHM-03, IHM-42).

// The channel of the announcements, shared by every tab of the app's origin.
const CHANNEL = 'egoscope-device-drafts';

/**
 * Tells every tab of the app on this device that the device copies of drafts changed
 * (IHM-03, IHM-42).
 */
export function announceDraftsChange(): void {
  const channel = new BroadcastChannel(CHANNEL);
  channel.postMessage(null);
  channel.close();
}

/**
 * Watches the device copies of drafts: calls `onChange` after each write, deletion or
 * erasure of them, made in this tab or in another tab of the app on the device, until the
 * function that it returns stops it. The update banner waits on it for the draft that a
 * reload must not lose (IHM-03, IHM-42).
 */
export function watchDeviceDrafts(onChange: () => void): () => void {
  const channel = new BroadcastChannel(CHANNEL);
  channel.addEventListener('message', () => {
    onChange();
  });
  return () => {
    channel.close();
  };
}

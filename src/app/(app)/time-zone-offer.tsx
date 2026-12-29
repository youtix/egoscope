'use client';

import { useState, useSyncExternalStore } from 'react';

import { deviceTimeZone, formatZoneName, isSameTimeZone, isTimeZone } from '@/lib/time';
import { Banner, Button, LinkButton } from '@/lib/ui';
import { sentence } from '@/lib/wording';

import type { Route } from 'next';
import type { ReactNode } from 'react';

/**
 * The device's storage key of the zone whose offer the owner declined on this device
 * (CL-IHM-05): never sent to the server, and erased with the device's data at logout.
 */
const DECLINED_ZONE_KEY = 'egoscope.declinedTimeZone';

// Another page of the device that declines the offer tells this one through the storage event.
function subscribe(onChange: () => void): () => void {
  globalThis.addEventListener('storage', onChange);
  return () => {
    globalThis.removeEventListener('storage', onChange);
  };
}

/** The declined zone, or null when none is kept or the device refuses its storage. */
function declinedZone(): string | null {
  try {
    return localStorage.getItem(DECLINED_ZONE_KEY);
  } catch {
    return null;
  }
}

/** Keeps `zone` as declined on this device, when the device lets its storage be written. */
function keepDeclined(zone: string): void {
  try {
    localStorage.setItem(DECLINED_ZONE_KEY, zone);
  } catch {
    // A device that refuses its storage is offered the zone again on its next page.
  }
}

/**
 * The device's zone to offer: one that the time-zone database knows, another zone than the
 * owner's `setting` (an alias is the same zone), and not the one declined on this device.
 */
function offeredZone(setting: string): string | null {
  const device = deviceTimeZone();
  if (!isTimeZone(device) || isSameTimeZone(device, setting)) {
    return null;
  }
  const declined = declinedZone();
  return declined !== null && isSameTimeZone(declined, device) ? null : device;
}

// The server renders no offer: its zone is not the device's, which the device reads as it hydrates.
const offerNone = (): null => null;

export type TimeZoneOfferProps = Readonly<{
  /** The owner's zone, the `display.timeZone` setting. */
  setting: string;
  /**
   * The address of the display settings, `paths.display()`: the server gives it, since the
   * barrel of `navigation` holds the session guard, which no client component can load.
   */
  displayPath: Route;
}>;

/**
 * The offer to adopt the device's zone (IHM-14, CL-IHM-05), a banner that Home shows when
 * the device's zone differs from the owner's: accepting opens the display settings with that
 * zone chosen, where the announcement of TRV-27 comes before any save; declining hides it on
 * this device only, until the device's zone becomes yet another one. Nothing of the offer
 * reaches the server: the device's zone is read on the device, after hydration.
 */
export function TimeZoneOffer({ setting, displayPath }: TimeZoneOfferProps): ReactNode {
  const offered = useSyncExternalStore(subscribe, () => offeredZone(setting), offerNone);
  const [declinedHere, setDeclinedHere] = useState<string | null>(null);
  if (offered === null || offered === declinedHere) {
    return null;
  }
  const zone = formatZoneName(offered);
  const chosen = new URLSearchParams({ zone: offered });
  return (
    <Banner
      message={sentence('interface.timeZoneOffer', { zone, setting: formatZoneName(setting) })}
      actions={
        <>
          <LinkButton
            href={`${displayPath}?${chosen.toString()}`}
            label={sentence('interface.switchToZone', { zone })}
            variant="primary"
          />
          <Button
            label={sentence('interface.keepZone', { zone: formatZoneName(setting) })}
            onClick={() => {
              keepDeclined(offered);
              setDeclinedHere(offered);
            }}
          />
        </>
      }
    />
  );
}

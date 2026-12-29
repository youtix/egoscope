import { act, render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import axe from 'axe-core';
import { renderToString } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { TimeZoneOffer } from './time-zone-offer';

// The zone of the device, which the browser gives the time module.
const harness = vi.hoisted(() => ({ deviceTimeZone: vi.fn<() => string>() }));
vi.mock(import('@/lib/time'), async (importOriginal) => ({
  ...(await importOriginal()),
  deviceTimeZone: harness.deviceTimeZone,
}));

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
const DECLINED_ZONE_KEY = 'egoscope.declinedTimeZone';
const OFFER = 'This device is set to New York time, and the app shows times in Paris time.';
const SWITCH = 'Switch to New York time';
const KEEP = 'Keep Paris time';

/** The device in `zone`, the owner's setting Paris time, and the offer rendered. */
function renderOffer(zone: string, setting = 'Europe/Paris'): ReturnType<typeof render> {
  harness.deviceTimeZone.mockReturnValue(zone);
  return render(<TimeZoneOffer setting={setting} displayPath="/settings/display" />);
}

describe('TimeZoneOffer', () => {
  afterEach(() => {
    localStorage.clear();
  });

  it("[IHM-14] [CL-IHM-05] offers the device's zone when it differs from the setting, to adopt through the display settings", async () => {
    const { container } = renderOffer('America/New_York');

    expect(screen.getByRole('status')).toHaveTextContent(OFFER);
    expect(screen.getByRole('link', { name: SWITCH })).toHaveAttribute(
      'href',
      '/settings/display?zone=America%2FNew_York',
    );
    expect(screen.getByRole('button', { name: KEEP })).toBeVisible();
    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });

  it.each([
    ['the zone of the setting', 'Europe/Paris', 'Europe/Paris'],
    ['an alias of the zone of the setting', 'Asia/Calcutta', 'Asia/Kolkata'],
    ['a name that is no zone', 'Mars/Olympus', 'Europe/Paris'],
  ])('[IHM-14] [CL-IHM-05] offers nothing for a device in %s', (_, device, setting) => {
    const { container } = renderOffer(device, setting);

    expect(container).toBeEmptyDOMElement();
  });

  it('[CL-IHM-05] offers nothing in the server render, which does not know the device', () => {
    harness.deviceTimeZone.mockReturnValue('America/New_York');

    expect(
      renderToString(<TimeZoneOffer setting="Europe/Paris" displayPath="/settings/display" />),
    ).toBe('');
    expect(harness.deviceTimeZone).not.toHaveBeenCalled();
  });

  it('[IHM-14] [CL-IHM-05] hides the offer once declined, keeps the zone on the device only, and asks nothing of the server', async () => {
    const user = userEvent.setup();
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const { container, unmount } = renderOffer('America/New_York');

    await user.click(screen.getByRole('button', { name: KEEP }));

    expect(container).toBeEmptyDOMElement();
    expect(localStorage.getItem(DECLINED_ZONE_KEY)).toBe('America/New_York');
    expect(fetchSpy).not.toHaveBeenCalled();
    unmount();
    expect(renderOffer('America/New_York').container).toBeEmptyDOMElement();
  });

  it('[CL-IHM-05] offers again once the device moves to yet another zone, and not for the declined one under an alias', () => {
    localStorage.setItem(DECLINED_ZONE_KEY, 'Asia/Calcutta');

    expect(renderOffer('Asia/Kolkata').container).toBeEmptyDOMElement();
    expect(renderOffer('America/New_York').container).toHaveTextContent(OFFER);
  });

  it('[CL-IHM-05] hides the offer that another page of the device declined', () => {
    const { container } = renderOffer('America/New_York');

    act(() => {
      localStorage.setItem(DECLINED_ZONE_KEY, 'America/New_York');
      globalThis.dispatchEvent(new StorageEvent('storage', { key: DECLINED_ZONE_KEY }));
    });

    expect(container).toBeEmptyDOMElement();
  });

  it('[CL-IHM-05] on a device that refuses its storage, offers the zone and hides it once declined on the page', async () => {
    const user = userEvent.setup();
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('Storage is disabled.', 'SecurityError');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('Storage is disabled.', 'SecurityError');
    });
    const { container } = renderOffer('America/New_York');
    expect(container).toHaveTextContent(OFFER);

    await user.click(screen.getByRole('button', { name: KEEP }));

    expect(container).toBeEmptyDOMElement();
  });
});

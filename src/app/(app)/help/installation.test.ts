import { describe, expect, it } from 'vitest';

import { sentence } from '@/lib/wording';

import { INSTALL_BROWSERS, INSTALL_GUIDES, installBrowserOf, listedBrowsers } from './installation';

import type { InstallBrowser } from './installation';

// Invented versions: only the markers that a browser puts in its agent count.
const USER_AGENTS = {
  iosSafari:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
  ipadSafari:
    'Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
  iosChrome:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/130.0.0.0 Mobile/15E148 Safari/604.1',
  iosFirefox:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) FxiOS/130.0 Mobile/15E148 Safari/605.1.15',
  iosEdge:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 EdgiOS/130.0.0.0 Mobile/15E148 Safari/605.1.15',
  androidChrome:
    'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36',
  samsung:
    'Mozilla/5.0 (Linux; Android 14; SM-S911B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/26.0 Chrome/122.0.0.0 Mobile Safari/537.36',
  androidEdge:
    'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36 EdgA/130.0.0.0',
  androidFirefox: 'Mozilla/5.0 (Android 14; Mobile; rv:130.0) Gecko/130.0 Firefox/130.0',
  desktopChrome:
    'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
  headlessChrome:
    'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/130.0.0.0 Safari/537.36',
  desktopEdge:
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36 Edg/130.0.0.0',
  desktopOpera:
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36 OPR/115.0.0.0',
  desktopFirefox: 'Mozilla/5.0 (X11; Linux x86_64; rv:130.0) Gecko/20100101 Firefox/130.0',
  macSafari:
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15',
} as const;

describe('installBrowserOf', () => {
  it.each<readonly [string, string, InstallBrowser]>([
    ['Safari on an iPhone', USER_AGENTS.iosSafari, 'ios-safari'],
    ['Safari on an iPad that asks for the mobile site', USER_AGENTS.ipadSafari, 'ios-safari'],
    ['Chrome on iOS, which says CriOS', USER_AGENTS.iosChrome, 'ios-other'],
    ['Firefox on iOS, which says FxiOS', USER_AGENTS.iosFirefox, 'ios-other'],
    ['Edge on iOS, which says EdgiOS', USER_AGENTS.iosEdge, 'ios-other'],
    ['Chrome on Android', USER_AGENTS.androidChrome, 'android-chrome'],
    ['Samsung Internet, which also says Chrome', USER_AGENTS.samsung, 'samsung-internet'],
    ['Chrome on a computer', USER_AGENTS.desktopChrome, 'desktop-chrome'],
    ['a headless Chrome, which is a Chrome', USER_AGENTS.headlessChrome, 'desktop-chrome'],
    ['Edge on a computer, which also says Chrome', USER_AGENTS.desktopEdge, 'desktop-edge'],
  ])('[IHM-02] reads %s as %s', (_name, userAgent, expected) => {
    expect(installBrowserOf(userAgent)).toBe(expected);
  });

  it.each<readonly [string, string | null]>([
    ['Edge on Android, which Help gives no steps for', USER_AGENTS.androidEdge],
    ['Firefox on Android', USER_AGENTS.androidFirefox],
    ['Opera on a computer, which also says Chrome', USER_AGENTS.desktopOpera],
    ['Firefox on a computer', USER_AGENTS.desktopFirefox],
    [
      'Safari on a Mac, which an iPad that has not asked for the mobile site also announces',
      USER_AGENTS.macSafari,
    ],
    ['an empty agent', ''],
    ['a request without an agent', null],
  ])('[IHM-02] reads %s as none of the browsers with steps', (_name, userAgent) => {
    expect(installBrowserOf(userAgent)).toBeNull();
  });
});

describe('listedBrowsers', () => {
  it('[IHM-02] lists the browsers in their own order when none is the current one', () => {
    expect(listedBrowsers(null)).toStrictEqual([
      'ios-safari',
      'ios-other',
      'android-chrome',
      'samsung-internet',
      'desktop-chrome',
      'desktop-edge',
    ]);
  });

  it('[IHM-02] puts the current browser first and keeps the others in their order', () => {
    expect(listedBrowsers('samsung-internet')).toStrictEqual([
      'samsung-internet',
      'ios-safari',
      'ios-other',
      'android-chrome',
      'desktop-chrome',
      'desktop-edge',
    ]);
    expect(listedBrowsers('ios-safari')).toStrictEqual([...INSTALL_BROWSERS]);
  });
});

describe('INSTALL_GUIDES', () => {
  it('[IHM-02] gives each browser its named steps, Android and computers sharing the confirmation', () => {
    const written = INSTALL_BROWSERS.map((browser) => [
      sentence(INSTALL_GUIDES[browser].name),
      INSTALL_GUIDES[browser].steps.map((step) => sentence(step)),
    ]);

    expect(written).toStrictEqual([
      [
        'iPhone and iPad, Safari',
        [
          'Tap the Share button in the Safari bar.',
          'Scroll down and tap "Add to Home Screen".',
          'Tap "Add".',
        ],
      ],
      [
        'iPhone and iPad, Chrome, Firefox and Microsoft Edge',
        [
          'Tap the Share button next to the address bar.',
          'Tap "Add to Home Screen", under "More" if you do not see it, then tap "Add".',
        ],
      ],
      [
        'Android, Chrome',
        [
          'Tap the menu button, the three dots at the top right.',
          'Tap "Install app", or "Add to Home screen" if you do not see it.',
          'Confirm with "Install".',
        ],
      ],
      [
        'Android, Samsung Internet',
        [
          'Tap the menu button, the three lines at the bottom right.',
          'Tap "Add page to", then "Home screen".',
          'Confirm with "Add".',
        ],
      ],
      [
        'Computer, Chrome',
        [
          'Click the install icon at the right end of the address bar, or open the menu and choose "Install Egoscope".',
          'Confirm with "Install".',
        ],
      ],
      [
        'Computer, Microsoft Edge',
        [
          'Click the app icon at the right end of the address bar, or open the menu and choose "Apps", then "Install this site as an app".',
          'Confirm with "Install".',
        ],
      ],
    ]);
  });
});

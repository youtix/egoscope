/** The browsers whose installation steps Help gives (IHM-02), in the order Help lists them. */
export const INSTALL_BROWSERS = [
  'ios-safari',
  'ios-other',
  'android-chrome',
  'samsung-internet',
  'desktop-chrome',
  'desktop-edge',
] as const;

/** A browser whose installation steps Help gives (IHM-02). */
export type InstallBrowser = (typeof INSTALL_BROWSERS)[number];

/** The sentences that name a browser, none of which has a placeholder. */
type BrowserNameKey =
  | 'interface.helpBrowserAndroidChrome'
  | 'interface.helpBrowserDesktopChrome'
  | 'interface.helpBrowserDesktopEdge'
  | 'interface.helpBrowserIosOther'
  | 'interface.helpBrowserIosSafari'
  | 'interface.helpBrowserSamsungInternet';

/** The sentences of the installation steps, none of which has a placeholder. */
type StepKey =
  | 'interface.helpStepAndroidInstall'
  | 'interface.helpStepAndroidMenu'
  | 'interface.helpStepChromeInstall'
  | 'interface.helpStepConfirmInstall'
  | 'interface.helpStepEdgeInstall'
  | 'interface.helpStepIosOtherAdd'
  | 'interface.helpStepIosOtherShare'
  | 'interface.helpStepIosSafariAdd'
  | 'interface.helpStepIosSafariConfirm'
  | 'interface.helpStepIosSafariShare'
  | 'interface.helpStepSamsungAdd'
  | 'interface.helpStepSamsungConfirm'
  | 'interface.helpStepSamsungMenu';

/** The name of a browser, and the sentences of its installation steps, in order (IHM-02). */
export type InstallGuide = Readonly<{ name: BrowserNameKey; steps: readonly StepKey[] }>;

/** The installation guide of each browser; the confirmation is shared by Android and computers. */
export const INSTALL_GUIDES: Readonly<Record<InstallBrowser, InstallGuide>> = {
  'ios-safari': {
    name: 'interface.helpBrowserIosSafari',
    steps: [
      'interface.helpStepIosSafariShare',
      'interface.helpStepIosSafariAdd',
      'interface.helpStepIosSafariConfirm',
    ],
  },
  'ios-other': {
    name: 'interface.helpBrowserIosOther',
    steps: ['interface.helpStepIosOtherShare', 'interface.helpStepIosOtherAdd'],
  },
  'android-chrome': {
    name: 'interface.helpBrowserAndroidChrome',
    steps: [
      'interface.helpStepAndroidMenu',
      'interface.helpStepAndroidInstall',
      'interface.helpStepConfirmInstall',
    ],
  },
  'samsung-internet': {
    name: 'interface.helpBrowserSamsungInternet',
    steps: [
      'interface.helpStepSamsungMenu',
      'interface.helpStepSamsungAdd',
      'interface.helpStepSamsungConfirm',
    ],
  },
  'desktop-chrome': {
    name: 'interface.helpBrowserDesktopChrome',
    steps: ['interface.helpStepChromeInstall', 'interface.helpStepConfirmInstall'],
  },
  'desktop-edge': {
    name: 'interface.helpBrowserDesktopEdge',
    steps: ['interface.helpStepEdgeInstall', 'interface.helpStepConfirmInstall'],
  },
};

const SAMSUNG_INTERNET = /\bSamsungBrowser\//u;
const IOS_DEVICE = /\b(?:iPhone|iPad|iPod)\b/u;
// Chrome, Firefox, Edge and Opera on iOS are Safari underneath, under names of their own.
const IOS_OTHER_BROWSER = /\b(?:CriOS|FxiOS|EdgiOS|OPiOS)\//u;
// Edge on a computer; Edge on Android is "EdgA", on iOS "EdgiOS".
const DESKTOP_EDGE = /\bEdg\//u;
const ANDROID = /\bAndroid\b/u;
// "HeadlessChrome/" counts: a headless Chrome is a Chrome.
const CHROME = 'Chrome/';
// Edge on Android and Opera, built on Chrome, whose menus are not Chrome's.
const CHROME_LOOKALIKE = /\b(?:EdgA|OPR)\//u;

const RULES: readonly (readonly [InstallBrowser, (userAgent: string) => boolean])[] = [
  // Samsung Internet and desktop Edge carry "Chrome" in their agent: they come before Chrome.
  ['samsung-internet', (userAgent) => SAMSUNG_INTERNET.test(userAgent)],
  ['ios-other', (userAgent) => IOS_OTHER_BROWSER.test(userAgent)],
  ['ios-safari', (userAgent) => IOS_DEVICE.test(userAgent)],
  ['desktop-edge', (userAgent) => DESKTOP_EDGE.test(userAgent)],
  // A Chrome that says Android is Chrome on Android; any other is Chrome on a computer.
  [
    'android-chrome',
    (userAgent) =>
      ANDROID.test(userAgent) && userAgent.includes(CHROME) && !CHROME_LOOKALIKE.test(userAgent),
  ],
  [
    'desktop-chrome',
    (userAgent) => userAgent.includes(CHROME) && !CHROME_LOOKALIKE.test(userAgent),
  ],
];

/**
 * The browser of a user agent among those whose installation steps Help gives, or null for
 * any other, such as Firefox or Safari on a computer (IHM-02). iPadOS Safari announces a Mac
 * by default, so an iPad that has not asked for the mobile site reads as null too: Help then
 * lists every browser, none first.
 */
export function installBrowserOf(userAgent: string | null): InstallBrowser | null {
  return userAgent === null ? null : (RULES.find(([, matches]) => matches(userAgent))?.[0] ?? null);
}

/** The browsers in the order Help lists them: the current one first (IHM-02), the others as in `INSTALL_BROWSERS`. */
export function listedBrowsers(current: InstallBrowser | null): readonly InstallBrowser[] {
  return current === null
    ? INSTALL_BROWSERS
    : [current, ...INSTALL_BROWSERS.filter((browser) => browser !== current)];
}

import { Card, Disclosure } from '@/lib/ui';
import { sentence } from '@/lib/wording';

import { INSTALL_GUIDES, listedBrowsers } from './installation';

import type { InstallBrowser } from './installation';
import type { ReactNode } from 'react';

export type InstallationGuidesProps = Readonly<{
  /** The browser of the device, or null when it is none of those that Help gives steps for. */
  current: InstallBrowser | null;
}>;

/**
 * What the installed app brings and the installation steps of each browser, the current
 * browser's first and open (IHM-02), then what to do when a browser offers no installation.
 */
export function InstallationGuides({ current }: InstallationGuidesProps): ReactNode {
  return (
    <Card title={sentence('interface.helpInstallTitle')}>
      <p>{sentence('interface.helpInstallBrings')}</p>
      {listedBrowsers(current).map((browser) => {
        const guide = INSTALL_GUIDES[browser];
        const name = sentence(guide.name);
        const isCurrent = browser === current;
        return (
          <Disclosure
            key={browser}
            summary={isCurrent ? sentence('interface.helpYourBrowser', { browser: name }) : name}
            defaultOpen={isCurrent}
          >
            <ol className="flex list-decimal flex-col gap-2 pl-5">
              {guide.steps.map((step) => (
                <li key={step}>{sentence(step)}</li>
              ))}
            </ol>
          </Disclosure>
        );
      })}
      <p>{sentence('interface.helpNoInstallation')}</p>
    </Card>
  );
}

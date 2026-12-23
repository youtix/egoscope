import { headers } from 'next/headers';

import { installBrowserOf } from './installation';
import { InstallationGuides } from './installation-guides';

import type { ReactNode } from 'react';

/**
 * The installation part of Help, first on the screen so that the guide's install step
 * lands on it (IHM-02, IHM-53). The browser comes from the request's `user-agent` header,
 * so that the server and the first client render agree.
 */
export async function InstallationBlock(): Promise<ReactNode> {
  const requestHeaders = await headers();
  return <InstallationGuides current={installBrowserOf(requestHeaders.get('user-agent'))} />;
}

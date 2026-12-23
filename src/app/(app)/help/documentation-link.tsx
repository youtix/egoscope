'use client';

import { useOnlineStatus } from '@/lib/offline';
import { LinkButton } from '@/lib/ui';
import { sentence } from '@/lib/wording';

import type { ReactNode } from 'react';

export type DocumentationLinkProps = Readonly<{
  /** The address of the documentation, which lives outside the app. */
  href: string;
}>;

/**
 * The link to the documentation, which opens outside the app in a new tab; while the device
 * is offline, the screen says that the link needs a connection (TRV-79, CL-IHM-09).
 */
export function DocumentationLink({ href }: DocumentationLinkProps): ReactNode {
  const isOffline = useOnlineStatus() === 'offline';
  return (
    <>
      <div>
        <LinkButton href={new URL(href)} label={sentence('interface.helpDocumentation')} />
      </div>
      {isOffline && <p>{sentence('interface.helpDocumentationOffline')}</p>}
    </>
  );
}

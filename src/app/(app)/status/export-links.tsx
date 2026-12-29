'use client';

import { useOnlineStatus } from '@/lib/offline';
import { Button, LinkButton } from '@/lib/ui';
import { sentence } from '@/lib/wording';

import type { ExportKind } from '@/lib/backups';
import type { SentenceKey } from '@/lib/wording';
import type { ReactNode } from 'react';

// The exports in the order of the links, the full one first.
const EXPORTS = [
  ['full', 'crossCutting.statusDownloadFull'],
  ['players', 'crossCutting.statusDownloadPlayers'],
  ['events', 'crossCutting.statusDownloadEvents'],
  ['cases', 'crossCutting.statusDownloadCases'],
  ['profiles', 'crossCutting.statusDownloadProfiles'],
] as const satisfies readonly (readonly [ExportKind, SentenceKey])[];

/**
 * The downloads of the full export and of the four spreadsheet exports (TRV-52, TRV-56,
 * IHM-70): links to the files, which leave the screen in place. Offline, each is a disabled
 * button that says why, since only the server makes the file (IHM-58).
 */
export function ExportLinks(): ReactNode {
  const isOffline = useOnlineStatus() === 'offline';
  return (
    <ul className="flex flex-col items-start gap-3">
      {EXPORTS.map(([kind, key]) => (
        <li key={kind}>
          {isOffline ? (
            <Button
              label={sentence(key)}
              disabledReason={sentence('interface.unavailableOffline')}
            />
          ) : (
            <LinkButton href={`/api/exports/${kind}`} label={sentence(key)} />
          )}
        </li>
      ))}
    </ul>
  );
}

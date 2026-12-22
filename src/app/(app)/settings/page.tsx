import { guardScreen, isLotActive, paths } from '@/lib/navigation';
import { Card, LinkButton, PageHeader } from '@/lib/ui';
import { sentence } from '@/lib/wording';

import type { ReactNode } from 'react';

// The sections of the hub, in their order, each with the lot that serves it (IHM-37).
const SECTIONS = [
  {
    lot: 1,
    title: 'account',
    summary: 'accountSummary',
    link: 'openAccount',
    href: paths.account(),
  },
  {
    lot: 1,
    title: 'display',
    summary: 'displaySummary',
    link: 'openDisplay',
    href: paths.display(),
  },
  {
    lot: 1,
    title: 'parameters',
    summary: 'parametersSummary',
    link: 'openParameters',
    href: paths.parameters(),
  },
  {
    lot: 2,
    title: 'notifications',
    summary: 'notificationsSummary',
    link: 'openNotifications',
    href: paths.notifications(),
  },
  { lot: 1, title: 'help', summary: 'helpSummary', link: 'openHelp', href: paths.help() },
] as const;

/**
 * /settings, the settings hub (IHM-37, CL-IHM-09): a sentence and a link for each section,
 * Notifications in Lot 2 only, and Help, whose one screen it links to and copies nothing of.
 */
export default async function SettingsPage(): Promise<ReactNode> {
  await guardScreen(paths.settings());
  return (
    <div className="flex flex-col gap-8">
      <PageHeader title={sentence('interface.settings')} />
      {SECTIONS.filter(({ lot }) => isLotActive(lot)).map(({ title, summary, link, href }) => (
        <Card
          key={title}
          title={sentence(`interface.${title}`)}
          actions={<LinkButton href={href} label={sentence(`interface.${link}`)} />}
        >
          <p>{sentence(`interface.${summary}`)}</p>
        </Card>
      ))}
    </div>
  );
}

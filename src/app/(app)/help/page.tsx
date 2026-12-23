import { guardScreen, paths } from '@/lib/navigation';
import { PageHeader } from '@/lib/ui';
import { sentence } from '@/lib/wording';

import { AboutBlock } from './about-block';
import { DocumentationBlock } from './documentation-block';
import { GlossaryBlock } from './glossary-block';
import { GuideBlock } from './guide-block';
import { InstallationBlock } from './installation-block';

import type { ReactNode } from 'react';

/**
 * /help, the one Help screen (module map section 3.3; IHM-02, IHM-15, IHM-53, TRV-79,
 * CL-IHM-09): how to install the app, first, since the guide's install step lands here; the
 * guide to reopen; the documentation and Method and limits; the glossary; the version and the
 * data attribution. Each block reads what it shows once the session is checked.
 */
export default async function HelpPage(): Promise<ReactNode> {
  await guardScreen(paths.help());
  return (
    <div className="flex flex-col gap-6">
      <PageHeader title={sentence('interface.help')} />
      <InstallationBlock />
      <GuideBlock />
      <DocumentationBlock />
      <GlossaryBlock />
      <AboutBlock />
    </div>
  );
}

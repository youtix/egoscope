import { guardScreen, paths } from '@/lib/navigation';
import { registry } from '@/lib/tasks';
import { formatZoneStatement } from '@/lib/time';
import { PageHeader } from '@/lib/ui';
import { sentence } from '@/lib/wording';

import { RestoreSection } from './backups-restore-section';
import { BackupsSection } from './backups-section';
import { ClassificationSection } from './classification-section';
import { ExportsSection } from './exports-section';
import { IncidentsSection } from './incidents-section';
import { startInstallationCheck } from './installation-check-actions';
import { InstallationCheckSection } from './installation-check-section';
import { PendingSection } from './pending-section';
import { statusContext } from './queries';
import { QuotasSection } from './quotas-section';
import { RefetchSection } from './refetch-section';
import { ServicesSection } from './services-section';
import { StorageSection } from './storage-section';
import { runTaskNow } from './task-run-actions';
import { RunTaskSection } from './task-run-section';
import { TasksSection } from './tasks-section';
import { TriggerSection } from './trigger-section';

import type { ReactNode } from 'react';

/**
 * The app status, /status (module map section 3.3; IHM-70, TRV-26, TRV-32, TRV-46), read
 * once the session is checked: the zone of its instants, then one section per subject, each
 * reading its owner's API on the server.
 */
export default async function AppStatusPage(): Promise<ReactNode> {
  await guardScreen(paths.status());
  const { zone } = await statusContext();
  return (
    <div className="flex flex-col gap-6">
      <PageHeader title={sentence('interface.appStatus')} description={formatZoneStatement(zone)} />
      <TasksSection registry={registry()} />

      <TriggerSection />

      <ServicesSection />

      <IncidentsSection />

      <PendingSection />

      <ClassificationSection />

      <RunTaskSection tasks={registry().map(({ key }) => key)} run={runTaskNow} />

      <RefetchSection />

      <InstallationCheckSection zone={zone} start={startInstallationCheck} />

      <QuotasSection />

      <StorageSection />

      <BackupsSection />

      <ExportsSection />

      <RestoreSection />
    </div>
  );
}

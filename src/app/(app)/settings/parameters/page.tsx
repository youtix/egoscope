import { getDb } from '@/lib/db';
import { activeLot } from '@/lib/env';
import { guardScreen, paths } from '@/lib/navigation';
import { PageHeader } from '@/lib/ui';
import { sentence } from '@/lib/wording';

import { ParameterList } from './parameter-list';
import { parametersScreen } from './queries';

import type { ReactNode } from 'react';

/**
 * /settings/parameters, the parameters screen (module map section 3.3; TRV-34, TRV-35,
 * IHM-37, CL-IHM-23): every parameter of the registry that the active lot reads, grouped by
 * owning file, read once the session is checked, each with its editor or a link to the screen
 * where it is set. A server without a database is a deployment fault, which the error screen
 * shows.
 */
export default async function ParametersPage(): Promise<ReactNode> {
  await guardScreen(paths.parameters());
  const database = await getDb();
  if (!database.ok) {
    throw new Error(`The server cannot read the parameters: ${database.error.kind}.`);
  }
  const screen = await parametersScreen(database.db, activeLot());
  return (
    <div className="flex flex-col gap-8">
      <PageHeader title={sentence('interface.parameters')} />
      <ParameterList screen={screen} />
    </div>
  );
}

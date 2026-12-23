import { getDb } from '@/lib/db';
import { guardScreen, paths } from '@/lib/navigation';

import { addressChoice, mergeScreen } from './merge-choice';
import { MergeScreen } from './merge-screen';

import type { ReactNode } from 'react';

/**
 * /types/merge, the merge of validated types (module map section 3.3; TAX-27, CL-TAX-20):
 * once the session is checked, the first step, or the chosen types that the search
 * parameters `type` (repeated) and `survivor` name, checked again on the database. A login
 * comes back to the first step, which loses nothing saved. A server without a database is a
 * deployment fault, which the error screen shows.
 */
export default async function MergePage({
  searchParams,
}: Readonly<PageProps<'/types/merge'>>): Promise<ReactNode> {
  await guardScreen(paths.mergeTypes());
  const database = await getDb();
  if (!database.ok) {
    throw new Error(`The server cannot read the types to merge: ${database.error.kind}.`);
  }
  const params = await searchParams;
  return (
    <MergeScreen
      screen={await mergeScreen(database.db, params)}
      addressChoice={addressChoice(params)}
    />
  );
}

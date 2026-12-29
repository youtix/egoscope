import { notFound } from 'next/navigation';

import { guardScreen, isLotActive, paths } from '@/lib/navigation';

import { validationScreen } from './queries';
import { TableBody } from './table-body';
import { TableHeader } from './table-header';

import type { ReactNode } from 'react';

/**
 * /validation, the validation table (module map section 3.3; IHM-35, SUI-23 to SUI-28,
 * DSN-29): its head, then the rows that the address's filter keeps, derived from the stored
 * cases at each request once the session is checked. It only reads. A Lot 2 screen, not found
 * while the lot is 1 (IHM-16).
 */
export default async function ValidationTablePage({
  searchParams,
}: Readonly<PageProps<'/validation'>>): Promise<ReactNode> {
  if (!isLotActive(2)) {
    notFound();
  }
  await guardScreen(paths.validationTable());
  const screen = await validationScreen(await searchParams);
  return (
    <>
      <TableHeader {...screen} />
      <TableBody {...screen} />
    </>
  );
}

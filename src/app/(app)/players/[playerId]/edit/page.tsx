import { notFound } from 'next/navigation';

import { guardScreen, paths } from '@/lib/navigation';
import { PageHeader } from '@/lib/ui';
import { sentence } from '@/lib/wording';

import { saveIdentity } from './actions';
import { IdentityForm } from './identity-form';
import { MappingSection } from './mapping-section';
import { identityToEdit } from './queries';

import type { ReactNode } from 'react';

/**
 * /players/[playerId]/edit, the identity of a followed player (module map section 3.3;
 * JOU-09, JOU-12, CL-JOU-16, CL-JOU-20): his name, his name variants, his current team and
 * his day and month of birth, read once the session is checked, then his stats-source mapping
 * (JOU-10). A player who is not followed answers "This item no longer exists" (CL-IHM-19).
 */
export default async function EditIdentityPage({
  params,
}: Readonly<PageProps<'/players/[playerId]/edit'>>): Promise<ReactNode> {
  const { playerId } = await params;
  await guardScreen(paths.editPlayer(playerId));
  const identity = await identityToEdit(playerId);
  if (identity === null) {
    notFound();
  }
  return (
    <>
      <PageHeader title={sentence('interface.editIdentity')} />
      <IdentityForm action={saveIdentity} identity={identity} />
      <MappingSection playerId={playerId} />
    </>
  );
}

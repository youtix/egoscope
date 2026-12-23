import { guardScreen, paths } from '@/lib/navigation';

import { ValidationScreen } from './validation-screen';

import type { ReactNode } from 'react';

/**
 * /types/[typeId]/validate, the validation of a proposal (module map section 3.3; TAX-12,
 * TAX-19, TAX-20): the screen reads the type once the session is checked.
 */
export default async function ValidationPage({
  params,
}: Readonly<PageProps<'/types/[typeId]/validate'>>): Promise<ReactNode> {
  const { typeId } = await params;
  await guardScreen(paths.validateType(typeId));
  return <ValidationScreen typeId={typeId} />;
}

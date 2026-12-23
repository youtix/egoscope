import { paths } from '@/lib/navigation';
import { Card, LinkButton } from '@/lib/ui';
import { sentence } from '@/lib/wording';

import { documentationAddress } from './documentation-address';
import { DocumentationLink } from './documentation-link';

import type { ReactNode } from 'react';

/** The links to the documentation of the public repository and to Method and limits (TRV-79, CL-IHM-09). */
export function DocumentationBlock(): ReactNode {
  return (
    <Card title={sentence('interface.helpDocumentationTitle')}>
      <DocumentationLink href={documentationAddress()} />
      <div>
        <LinkButton href={paths.method()} label={sentence('interface.methodAndLimits')} />
      </div>
    </Card>
  );
}

import { Card, DefinitionList } from '@/lib/ui';
import { glossaryListing, sentence } from '@/lib/wording';

import type { ReactNode } from 'react';

/**
 * Every term of glossary section 7.7 with its one-sentence definition, in the glossary's
 * order and as plain text under the term's own name (IHM-15, CL-IHM-26).
 */
export function GlossaryBlock(): ReactNode {
  return (
    <Card title={sentence('interface.helpGlossaryTitle')}>
      <DefinitionList
        items={glossaryListing().map(({ name, text }) => ({ term: name, details: text }))}
      />
    </Card>
  );
}

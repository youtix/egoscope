import { deploymentId } from '@/lib/env';
import { STATS_SOURCE_ATTRIBUTION } from '@/lib/stats-source';
import { Card, DefinitionList } from '@/lib/ui';
import { sentence } from '@/lib/wording';

import type { ReactNode } from 'react';

/**
 * The build version, which the host gives, and the attribution that the statistics source's
 * license requires (TRV-79, CL-IHM-09). A host that gives no version is said so, never
 * answered with a made-up number.
 */
export function AboutBlock(): ReactNode {
  return (
    <Card title={sentence('interface.helpAboutTitle')}>
      <DefinitionList
        items={[
          {
            term: sentence('interface.helpVersion'),
            details: deploymentId() ?? sentence('interface.helpVersionUnknown'),
          },
          { term: sentence('interface.helpDataSource'), details: STATS_SOURCE_ATTRIBUTION },
        ]}
      />
    </Card>
  );
}

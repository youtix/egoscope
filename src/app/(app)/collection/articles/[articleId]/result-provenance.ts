import { formatInstant } from '@/lib/time';
import { sentence, valueLabel } from '@/lib/wording';

import type { ResultProvenance } from '@/lib/detection';
import type { DefinitionItem } from '@/lib/ui';

/**
 * Where a classification result comes from, as the items of a definition list (DET-53,
 * DET-47, CL-DET-07): the instant in `zone`, the origin, the provider and model as stored
 * and written whole, `<ProviderName>/<model identifier>`, never parsed (A-8), the
 * instructions version, and, on a result that a player correction moved, that the owner
 * corrected the player and when. A result of origin `user` has no model and no
 * instructions version, so it shows neither; its provenance stays as it was after a
 * player correction.
 */
export function provenanceItems(
  provenance: ResultProvenance,
  zone: string,
): readonly DefinitionItem[] {
  const { modelId, instructionsVersion, playerCorrectedAt } = provenance;
  return [
    {
      term: sentence('detection.articleClassifiedAt'),
      details: formatInstant(provenance.classifiedAt, zone, 'short'),
    },
    {
      term: sentence('detection.bandOrigin'),
      details: valueLabel('ClassificationOrigin', provenance.origin),
    },
    ...(modelId === null ? [] : [{ term: sentence('detection.articleModel'), details: modelId }]),
    ...(instructionsVersion === null
      ? []
      : [{ term: sentence('detection.instructionsVersion'), details: instructionsVersion }]),
    ...(playerCorrectedAt === null
      ? []
      : [
          {
            term: sentence('detection.articlePlayerCorrection'),
            details: sentence('detection.articlePlayerCorrectedOn', {
              instant: formatInstant(playerCorrectedAt, zone, 'short'),
            }),
          },
        ]),
  ];
}

import type { PlayerPage } from '@/lib/screen-parts';
import type { FieldErrors } from '@/lib/ui';

/** The name of the field that sends the identity chosen among the candidates (JOU-10). */
export const IDENTITY_FIELD = 'identity';

/**
 * What an action on the mapping answers its form (JOU-10, JOU-12): nothing once it is
 * accepted, since the section then shows the new state; the error of the choice, or one
 * message on the whole form, beside the other followed player who has the identity already,
 * with the address of that player's page (CL-JOU-04).
 */
export type MappingFormState = Readonly<{
  errors?: FieldErrors;
  message?: string;
  followedAs?: Readonly<{ displayName: string; page: PlayerPage }>;
}>;

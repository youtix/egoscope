import { z } from 'zod';

import type { FieldErrors } from '@/lib/ui';

// The names of the two fields that the password form sends and that its Server Action reads:
// the current password, which the change requires, and the new one (IHM-09).
export const CURRENT_PASSWORD_FIELD = 'currentPassword';
export const NEW_PASSWORD_FIELD = 'newPassword';

/**
 * What the password form shows after a change: the error of a field or a message on the
 * whole change, such as a lockout of logins; or that the password was saved (IHM-09, TRV-61).
 */
export type PasswordChangeState = Readonly<{
  errors?: FieldErrors;
  message?: string;
  saved?: boolean;
}>;

/**
 * What a logout form shows after a logout: a message when the server could not end the
 * session; or the address that the device loads as a new document once it has erased its
 * data, the login page (IHM-08, CL-IHM-06).
 */
export type LogOutState = Readonly<{ message?: string; reloadAt?: `/log-in?${string}` }>;

/** The state of a form before its first submission. */
export const NOTHING_SENT: PasswordChangeState & LogOutState = {};

// The password form as its Server Action reads it (module map section 1.5): both passwords as
// the owner typed them, which `changePassword` judges.
const passwordChangeInput = z.object({
  [CURRENT_PASSWORD_FIELD]: z.string(),
  [NEW_PASSWORD_FIELD]: z.string(),
});

/** The password form's input: the current password and the new one. */
type PasswordChangeInput = z.infer<typeof passwordChangeInput>;

/** The first value of each of `names` in `formData`, null for a field it does not hold. */
const fieldsOf = (formData: FormData, names: readonly string[]) =>
  Object.fromEntries(names.map((name) => [name, formData.get(name)]));

/**
 * The input of the password form (IHM-09): the current password and the new one, as typed;
 * undefined for a form that no screen sends, whose field is missing or a file.
 */
export function passwordChangeInputOf(formData: FormData): PasswordChangeInput | undefined {
  return passwordChangeInput.safeParse(
    fieldsOf(formData, [CURRENT_PASSWORD_FIELD, NEW_PASSWORD_FIELD]),
  ).data;
}

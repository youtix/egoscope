/**
 * What the unlinking of Telegram answers (TEL-30): a success notice, the link unlinked or
 * already so, or an error message, the link left as it was.
 */
export type UnlinkState = Readonly<{ notice?: string; message?: string }>;

/** The answer of a form not yet submitted. */
export const UNLINK_IDLE: UnlinkState = {};

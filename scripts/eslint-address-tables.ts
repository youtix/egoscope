/**
 * The address tables of the outbound addresses, for which eslint.config.ts turns
 * `sonarjs/no-hardcoded-ip` off, and eslint-address-tables.test.ts probes both sides of
 * that line. The rule refuses every IP literal, so that no address of a host is written
 * into the code; these two files list the addresses and blocks that an adapter which
 * connects to an address from outside judges, and never contacts (coordinator
 * decision). Every other file keeps the rule, the other files of the outbound
 * addresses, of the link check, of the press feeds and their tests included.
 */

/** The files whose IP literals are data that the outbound addresses judge and never contact. */
export const ADDRESS_TABLES: readonly string[] = [
  'src/lib/outbound-addresses/address-rules.ts',
  'src/lib/outbound-addresses/address-rules.test.ts',
];

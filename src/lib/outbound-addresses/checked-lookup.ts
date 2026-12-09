// How an adapter that connects to an address from outside keeps to public addresses
// (TRV-66, CL-IMP-25): an IP address written in the address is judged as the URL
// parser gives it, before any request; a host name is resolved once for each request,
// with all its addresses, inside the lookup of the connection itself, so that the
// connection goes to the addresses just checked, never resolved again. This module
// resolves nothing and connects nowhere: the adapter passes it the resolver.
import { isIP } from 'node:net';

import { addressKind } from './address-rules';

import type { AddressKind, RefusedKind } from './address-rules';
import type { LookupAddress } from 'node:dns';
import type { LookupFunction } from 'node:net';

const BRACKETS = /^\[(?<address>.*)\]$/u;

/**
 * The IP address written as the host of `address`, without its brackets, or nothing
 * for a name, so that an adapter judges it before any request (TRV-66, CL-IMP-25).
 */
export function literalAddress(address: URL): string | undefined {
  const host = address.hostname.replace(BRACKETS, '$<address>');
  return isIP(host) === 0 ? undefined : host;
}

/**
 * How an adapter judges an address (TRV-66, CL-IMP-25): an address of
 * `allowedAddresses`, which only the tests give for their local servers, is public,
 * and any other is judged by `addressKind`.
 */
export function addressJudge(
  allowedAddresses: readonly string[] = [],
): (address: string) => AddressKind {
  const allowed = new Set(allowedAddresses);
  return (address) => (allowed.has(address) ? 'public' : addressKind(address));
}

/**
 * The lookup of one connection (TRV-66, CL-IMP-25): resolves the name once through
 * `resolve`, with all its addresses, and answers them only when `kindOf` judges every
 * one public; otherwise reports the kind of the first refused one through `onRefused`
 * and fails the connection. A name that answers no address is refused as `unreadable`,
 * and an error of the resolver is passed on unchanged.
 */
export function checkedLookup(
  resolve: LookupFunction,
  kindOf: (address: string) => AddressKind,
  onRefused: (kind: RefusedKind) => void,
): LookupFunction {
  return (hostname, options, callback) => {
    resolve(hostname, { ...options, all: true }, (error, answer, family) => {
      if (error !== null) {
        callback(error, answer, family);
        return;
      }
      const addresses: LookupAddress[] = Array.isArray(answer)
        ? answer
        : [{ address: answer, family: isIP(answer) }];
      const refused = addresses
        .map(({ address }) => kindOf(address))
        .find((kind): kind is RefusedKind => kind !== 'public');
      const [first] = addresses;
      if (refused !== undefined || first === undefined) {
        // A name that answers no address has none that could be checked.
        onRefused(refused ?? 'unreadable');
        callback(new Error(`The addresses of ${hostname} are refused.`), '');
      } else if (options.all === true) {
        callback(null, addresses);
      } else {
        callback(null, first.address, first.family);
      }
    });
  };
}

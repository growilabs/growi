import { lookup as dnsLookup } from 'node:dns/promises';
import http, { type IncomingMessage } from 'node:http';
import https from 'node:https';
import { isIP, type LookupFunction } from 'node:net';
import type { Readable } from 'node:stream';

import type { AddressPolicy } from './address-policy';
import { type AllowedHostEntry, isHostAllowed } from './allowed-hosts';

export type ResolvedAddress = {
  readonly address: string;
  readonly family: 4 | 6;
};

export type LookupAll = (
  hostname: string,
) => Promise<readonly ResolvedAddress[]>;

export type FetchImageOptions = {
  readonly allowedHosts: readonly AllowedHostEntry[];
  readonly isAllowedAddress: AddressPolicy;
  readonly lookup: LookupAll;
  /** timeout and job cancellation, combined by the caller */
  readonly signal: AbortSignal;
};

export type FetchRejectReason =
  | 'not_allowed_url'
  | 'non_public_address'
  | 'dns_failed'
  | 'too_many_redirects'
  | 'http_status'
  | 'network_error';

export type FetchImageResult =
  | {
      readonly ok: true;
      readonly contentType: string;
      readonly body: Readable;
      readonly host: string;
    }
  | {
      readonly ok: false;
      readonly reason: FetchRejectReason;
      readonly host: string;
    };

export const MAX_REDIRECTS = 5;

const REDIRECT_STATUSES: ReadonlySet<number> = new Set([
  301, 302, 303, 307, 308,
]);

const REQUEST_HEADERS = {
  'User-Agent': 'GROWI-BulkExport',
  Accept: 'image/*',
} as const;

// Agents of our own never pick up the proxy that NODE_USE_ENV_PROXY /
// --use-env-proxy puts on the global agents (see research.md, proxy
// Findings). keepAlive is off because the agent pools sockets by host and
// port, not by the addresses checked for one request.
const httpAgent = new http.Agent({ keepAlive: false });
const httpsAgent = new https.Agent({ keepAlive: false });

/** Production lookup: `dns.promises.lookup(hostname, { all: true, verbatim: true })`. */
export const lookupAll: LookupAll = async (hostname) => {
  const addresses = await dnsLookup(hostname, { all: true, verbatim: true });
  return addresses.map(({ address, family }) => ({
    address,
    family: family === 6 ? 6 : 4,
  }));
};

const unbracket = (hostname: string): string =>
  hostname.startsWith('[') && hostname.endsWith(']')
    ? hostname.slice(1, -1)
    : hostname;

const isAllowedUrl = (
  url: URL,
  allowedHosts: readonly AllowedHostEntry[],
): boolean =>
  (url.protocol === 'http:' || url.protocol === 'https:') &&
  isHostAllowed(url.hostname, allowedHosts);

/** Settles with `promise`, or rejects with `signal.reason` once `signal` aborts. */
const untilAborted = <T>(
  promise: Promise<T>,
  signal: AbortSignal,
): Promise<T> =>
  new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(resolve, reject).finally(() => {
      signal.removeEventListener('abort', onAbort);
    });
  });

type VetResult =
  | { readonly ok: true; readonly addresses: readonly ResolvedAddress[] }
  | { readonly ok: false; readonly reason: FetchRejectReason };

const vetAddresses = async (
  host: string,
  options: FetchImageOptions,
): Promise<VetResult> => {
  const family = isIP(host);
  // Node connects to an IP host without calling `lookup`
  if (family === 4 || family === 6) {
    return options.isAllowedAddress(host)
      ? { ok: true, addresses: [{ address: host, family }] }
      : { ok: false, reason: 'non_public_address' };
  }

  let addresses: readonly ResolvedAddress[];
  try {
    addresses = await untilAborted(options.lookup(host), options.signal);
  } catch {
    if (options.signal.aborted) throw options.signal.reason;
    return { ok: false, reason: 'dns_failed' };
  }
  if (addresses.length === 0) return { ok: false, reason: 'dns_failed' };
  if (!addresses.every(({ address }) => options.isAllowedAddress(address))) {
    return { ok: false, reason: 'non_public_address' };
  }
  return { ok: true, addresses };
};

/** Answers the socket's lookup with the vetted addresses only, so nothing is resolved again. */
const pinnedLookup =
  (addresses: readonly ResolvedAddress[]): LookupFunction =>
  (_hostname, lookupOptions, callback) => {
    // Node 24 asks for every address (`all`) when autoSelectFamily is on
    if (lookupOptions.all) {
      callback(
        null,
        addresses.map(({ address, family }) => ({ address, family })),
      );
      return;
    }
    const [first] = addresses;
    callback(null, first.address, first.family);
  };

/**
 * Resolves with the response, or `undefined` on a network failure.
 * Rejects with `signal.reason` when `signal` aborts before the response.
 */
const sendRequest = (
  url: URL,
  host: string,
  addresses: readonly ResolvedAddress[],
  signal: AbortSignal,
): Promise<IncomingMessage | undefined> =>
  new Promise((resolve, reject) => {
    const isHttps = url.protocol === 'https:';
    const requestOptions: https.RequestOptions = {
      host,
      port: url.port === '' ? undefined : Number(url.port),
      path: `${url.pathname}${url.search}`,
      headers: REQUEST_HEADERS,
      lookup: pinnedLookup(addresses),
    };
    const req = isHttps
      ? https.request({ ...requestOptions, agent: httpsAgent })
      : http.request({ ...requestOptions, agent: httpAgent });

    const onAbort = () => {
      req.destroy();
      reject(signal.reason);
    };
    signal.addEventListener('abort', onAbort, { once: true });

    const settleAsNetworkError = () => {
      signal.removeEventListener('abort', onAbort);
      // No-op once the response has resolved the promise
      resolve(undefined);
    };
    // Stays attached for the request's lifetime: a late socket error must
    // not become an unhandled 'error' event.
    req.on('error', settleAsNetworkError);
    // Some answers end the request with 'close' alone, such as a
    // 101 Switching Protocols that Node drops for lack of an 'upgrade' listener.
    req.on('close', settleAsNetworkError);

    req.on('response', (res) => {
      signal.removeEventListener('abort', onAbort);
      const destroyBody = () => res.destroy(signal.reason);
      signal.addEventListener('abort', destroyBody, { once: true });
      res.once('close', () => signal.removeEventListener('abort', destroyBody));
      resolve(res);
    });

    req.end();
  });

/** Rejects only with `signal.reason` when `signal` aborts. */
export async function fetchImage(
  url: URL,
  options: FetchImageOptions,
): Promise<FetchImageResult> {
  const { signal } = options;
  let current = url;

  for (let redirects = 0; ; redirects += 1) {
    signal.throwIfAborted();
    const host = current.hostname;
    const failed = (reason: FetchRejectReason): FetchImageResult => ({
      ok: false,
      reason,
      host,
    });

    if (!isAllowedUrl(current, options.allowedHosts)) {
      return failed('not_allowed_url');
    }

    const connectHost = unbracket(host);
    // biome-ignore lint/performance/noAwaitInLoops: each redirect hop depends on the previous response
    const vetted = await vetAddresses(connectHost, options);
    if (!vetted.ok) return failed(vetted.reason);

    // An abort listener added to an already-aborted signal never fires
    signal.throwIfAborted();
    const res = await sendRequest(
      current,
      connectHost,
      vetted.addresses,
      signal,
    );
    if (res == null) {
      signal.throwIfAborted();
      return failed('network_error');
    }
    signal.throwIfAborted();

    const status = res.statusCode ?? 0;
    if (status >= 200 && status < 300) {
      return {
        ok: true,
        // Raw header value; toExternalAssetFileName normalizes it
        contentType: res.headers['content-type'] ?? '',
        body: res,
        host,
      };
    }

    res.destroy();
    if (!REDIRECT_STATUSES.has(status)) return failed('http_status');

    const { location } = res.headers;
    if (location == null) return failed('http_status');
    if (redirects >= MAX_REDIRECTS) return failed('too_many_redirects');

    const next = URL.parse(location, current);
    if (next == null) return failed('not_allowed_url');
    current = next;
  }
}

import { readFileSync } from 'node:fs';
import http, { type IncomingHttpHeaders } from 'node:http';
import https from 'node:https';
import net, { type AddressInfo, type Socket } from 'node:net';
import path from 'node:path';
import type { Readable } from 'node:stream';

import type { AddressPolicy } from './address-policy';
import { type AllowedHostEntry, parseAllowedHostEntry } from './allowed-hosts';
import {
  type FetchImageResult,
  fetchImage,
  type LookupAll,
  MAX_REDIRECTS,
  type ResolvedAddress,
} from './safe-image-fetch';

type RecordedRequest = {
  readonly url: string;
  readonly headers: IncomingHttpHeaders;
};

type TestServer = {
  readonly port: number;
  readonly requests: RecordedRequest[];
};

const openServers: (http.Server | https.Server)[] = [];

const listen = async (
  server: http.Server | https.Server,
  host = '127.0.0.1',
): Promise<number> => {
  openServers.push(server);
  await new Promise<void>((resolve) => server.listen(0, host, resolve));
  const { port } = server.address() as AddressInfo;
  return port;
};

const startServer = async (
  handler: http.RequestListener,
  host = '127.0.0.1',
): Promise<TestServer> => {
  const requests: RecordedRequest[] = [];
  const server = http.createServer((req, res) => {
    requests.push({ url: req.url ?? '', headers: req.headers });
    handler(req, res);
  });
  const port = await listen(server, host);
  return { port, requests };
};

/** A port on which nothing listens. */
const closedPort = async (): Promise<number> => {
  const server = http.createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise((resolve) => server.close(resolve));
  return port;
};

const rawServers: net.Server[] = [];
const rawSockets: Socket[] = [];

/** A TCP server that answers the first bytes of a request with `reply` as is, then closes. */
const startRawServer = async (reply: string): Promise<number> => {
  const server = net.createServer((socket) => {
    rawSockets.push(socket);
    socket.once('data', () => socket.end(reply));
  });
  rawServers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return port;
};

afterEach(async () => {
  for (const socket of rawSockets.splice(0)) socket.destroy();
  await Promise.all([
    ...openServers.splice(0).map((server) => {
      // close() waits for open connections, which the slow-response tests hold
      server.closeAllConnections();
      return new Promise((resolve) => server.close(resolve));
    }),
    ...rawServers
      .splice(0)
      .map((server) => new Promise((resolve) => server.close(resolve))),
  ]);
});

const v4 = (address: string): ResolvedAddress => ({ address, family: 4 });

const entries = (...raw: string[]): AllowedHostEntry[] =>
  raw.map((text) => {
    const result = parseAllowedHostEntry(text);
    if (!result.ok) throw new Error(`invalid test entry ${text}`);
    return result.entry;
  });

const ALLOWED_HOSTS = entries(
  'img.example.test',
  'cdn.example.test',
  'internal.example.test',
  '127.0.0.1',
  '::1',
);

const DNS: Readonly<Record<string, readonly ResolvedAddress[]>> = {
  'img.example.test': [v4('127.0.0.1')],
  'cdn.example.test': [v4('127.0.0.1')],
  'internal.example.test': [v4('10.0.0.1')],
  // Not in ALLOWED_HOSTS, but resolves to the test server
  'other.example.test': [v4('127.0.0.1')],
};

const lookupFromTable: LookupAll = async (hostname) => DNS[hostname] ?? [];

// The real policy forbids loopback; the tests stand in for it with a policy
// that accepts only the test server's addresses.
const onlyTestServer: AddressPolicy = (address) =>
  address === '127.0.0.1' || address === '::1';

const fetchWith = (
  url: string,
  overrides: Partial<Parameters<typeof fetchImage>[1]> = {},
): Promise<FetchImageResult> =>
  fetchImage(new URL(url), {
    allowedHosts: ALLOWED_HOSTS,
    isAllowedAddress: onlyTestServer,
    lookup: lookupFromTable,
    signal: AbortSignal.timeout(5000),
    ...overrides,
  });

const expectOk = (result: FetchImageResult) => {
  if (!result.ok) {
    throw new Error(`expected ok, got ${result.reason} for ${result.host}`);
  }
  return result;
};

const readAll = async (body: Readable): Promise<string> => {
  const chunks: Buffer[] = [];
  for await (const chunk of body) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks).toString();
};

const servePng: http.RequestListener = (_req, res) => {
  res.writeHead(200, { 'Content-Type': 'image/png; charset=binary' });
  res.end('PNGDATA');
};

describe('fetchImage', () => {
  it('returns the raw content type, the body stream and the host of a 2xx answer', async () => {
    const server = await startServer(servePng);

    const result = expectOk(
      await fetchWith(`http://img.example.test:${server.port}/a.png?x=1`),
    );

    expect(result.contentType).toBe('image/png; charset=binary');
    expect(result.host).toBe('img.example.test');
    expect(await readAll(result.body)).toBe('PNGDATA');
    expect(server.requests.map((r) => r.url)).toEqual(['/a.png?x=1']);
  });

  it('returns an empty content type when the answer has none', async () => {
    const server = await startServer((_req, res) => {
      res.removeHeader('Content-Type');
      res.end('DATA');
    });

    const result = expectOk(
      await fetchWith(`http://img.example.test:${server.port}/`),
    );

    expect(result.contentType).toBe('');
    result.body.destroy();
  });

  describe('request headers (9.6)', () => {
    it('sends only User-Agent and Accept: image/* besides the headers Node adds', async () => {
      const server = await startServer(servePng);

      expectOk(
        await fetchWith(`http://img.example.test:${server.port}/`),
      ).body.destroy();

      const [{ headers }] = server.requests;
      expect(Object.keys(headers).sort()).toEqual([
        'accept',
        'connection',
        'host',
        'user-agent',
      ]);
      expect(headers.accept).toBe('image/*');
    });

    it('does not turn credentials written in the URL into an Authorization header', async () => {
      const server = await startServer(servePng);

      expectOk(
        await fetchWith(`http://user:secret@img.example.test:${server.port}/`),
      ).body.destroy();

      expect(Object.keys(server.requests[0].headers).sort()).toEqual([
        'accept',
        'connection',
        'host',
        'user-agent',
      ]);
    });
  });

  describe('URL check (8.6, 8.7)', () => {
    it('does not fetch a host outside the allowed hosts', async () => {
      const server = await startServer(servePng);

      const result = await fetchWith(
        `http://other.example.test:${server.port}/`,
      );

      expect(result).toEqual({
        ok: false,
        reason: 'not_allowed_url',
        host: 'other.example.test',
      });
      expect(server.requests).toEqual([]);
    });

    it.each([
      'ftp://img.example.test/a.png',
      'file://img.example.test/a.png',
    ])('does not fetch %s', async (url) => {
      const result = await fetchWith(url);

      expect(result).toMatchObject({ ok: false, reason: 'not_allowed_url' });
    });
  });

  describe('address check (9.1, 9.2, 9.3)', () => {
    it('does not connect when any one of the resolved addresses is not allowed', async () => {
      const server = await startServer(servePng);
      const lookup: LookupAll = async () => [v4('127.0.0.1'), v4('10.0.0.1')];

      const result = await fetchWith(
        `http://img.example.test:${server.port}/`,
        { lookup },
      );

      expect(result).toEqual({
        ok: false,
        reason: 'non_public_address',
        host: 'img.example.test',
      });
      expect(server.requests).toEqual([]);
    });

    it('connects to the address it checked even when the name later resolves elsewhere', async () => {
      const server = await startServer(servePng);
      let calls = 0;
      // A second answer would point at an address where nothing listens
      const lookup: LookupAll = () => {
        calls += 1;
        return Promise.resolve(
          calls === 1 ? [v4('127.0.0.1')] : [v4('127.0.0.2')],
        );
      };

      const result = expectOk(
        await fetchWith(`http://img.example.test:${server.port}/`, {
          isAllowedAddress: () => true,
          lookup,
        }),
      );
      result.body.destroy();

      expect(server.requests).toHaveLength(1);
    });

    it('applies the address check to a host written as an IPv4 address', async () => {
      const server = await startServer(servePng);

      const result = await fetchWith(`http://127.0.0.1:${server.port}/`, {
        isAllowedAddress: () => false,
      });

      expect(result).toEqual({
        ok: false,
        reason: 'non_public_address',
        host: '127.0.0.1',
      });
      expect(server.requests).toEqual([]);
    });

    it('applies the address check to a host written as an IPv4 number', async () => {
      const server = await startServer(servePng);

      // 2130706433 is 127.0.0.1
      const result = await fetchWith(`http://2130706433:${server.port}/`, {
        isAllowedAddress: (address) => address !== '127.0.0.1',
      });

      expect(result).toMatchObject({ ok: false, reason: 'non_public_address' });
      expect(server.requests).toEqual([]);
    });

    it('fetches from a host written as an IPv6 address once its address is allowed', async () => {
      const server = await startServer(servePng, '::1');

      const result = expectOk(
        await fetchWith(`http://[::1]:${server.port}/a.png`),
      );

      expect(await readAll(result.body)).toBe('PNGDATA');
    });

    it('reports dns_failed when the name does not resolve', async () => {
      const failing: LookupAll = () => Promise.reject(new Error('ENOTFOUND'));

      await expect(
        fetchWith('http://img.example.test/', { lookup: failing }),
      ).resolves.toEqual({
        ok: false,
        reason: 'dns_failed',
        host: 'img.example.test',
      });
      await expect(
        fetchWith('http://img.example.test/', { lookup: async () => [] }),
      ).resolves.toMatchObject({ ok: false, reason: 'dns_failed' });
    });
  });

  describe('redirects (8.7, 9.4, 9.5)', () => {
    it.each([
      301, 302, 303, 307, 308,
    ])('follows a %i redirect with a relative Location', async (status) => {
      const server = await startServer((req, res) => {
        if (req.url === '/moved') {
          res.writeHead(status, { Location: '/a.png' });
          res.end();
          return;
        }
        servePng(req, res);
      });

      const result = expectOk(
        await fetchWith(`http://img.example.test:${server.port}/moved`),
      );

      expect(await readAll(result.body)).toBe('PNGDATA');
      expect(server.requests.map((r) => r.url)).toEqual(['/moved', '/a.png']);
    });

    it('checks the allowed hosts again for the redirect target', async () => {
      const server = await startServer((req, res) => {
        if (req.url === '/moved') {
          res.writeHead(302, {
            Location: `http://other.example.test:${server.port}/a.png`,
          });
          res.end();
          return;
        }
        servePng(req, res);
      });

      const result = await fetchWith(
        `http://img.example.test:${server.port}/moved`,
      );

      expect(result).toEqual({
        ok: false,
        reason: 'not_allowed_url',
        host: 'other.example.test',
      });
      expect(server.requests.map((r) => r.url)).toEqual(['/moved']);
    });

    it('checks the addresses again for the redirect target', async () => {
      const server = await startServer((_req, res) => {
        res.writeHead(302, {
          Location: `http://internal.example.test:${server.port}/a.png`,
        });
        res.end();
      });

      const result = await fetchWith(
        `http://img.example.test:${server.port}/moved`,
      );

      expect(result).toEqual({
        ok: false,
        reason: 'non_public_address',
        host: 'internal.example.test',
      });
      expect(server.requests).toHaveLength(1);
    });

    it.each([
      'ftp://img.example.test/a.png',
      'file:///etc/passwd',
      'data:image/png;base64,AA==',
    ])('does not follow a redirect to %s', async (location) => {
      const server = await startServer((_req, res) => {
        res.writeHead(302, { Location: location });
        res.end();
      });

      const result = await fetchWith(
        `http://img.example.test:${server.port}/moved`,
      );

      expect(result).toMatchObject({ ok: false, reason: 'not_allowed_url' });
      expect(server.requests).toHaveLength(1);
    });

    it('reports http_status for a redirect without Location', async () => {
      const server = await startServer((_req, res) => {
        res.writeHead(302);
        res.end();
      });

      const result = await fetchWith(
        `http://img.example.test:${server.port}/moved`,
      );

      expect(result).toEqual({
        ok: false,
        reason: 'http_status',
        host: 'img.example.test',
      });
    });

    // /hop/<n> redirects to /hop/<n + 1> until n reaches `hops`, then answers the image
    const startRedirectChain = (hops: number) =>
      startServer((req, res) => {
        const n = Number(req.url?.split('/').at(-1));
        if (n < hops) {
          res.writeHead(302, { Location: `/hop/${n + 1}` });
          res.end();
          return;
        }
        servePng(req, res);
      });

    it(`follows up to ${MAX_REDIRECTS} redirects`, async () => {
      const server = await startRedirectChain(MAX_REDIRECTS);

      const result = expectOk(
        await fetchWith(`http://img.example.test:${server.port}/hop/0`),
      );

      expect(await readAll(result.body)).toBe('PNGDATA');
      expect(server.requests).toHaveLength(MAX_REDIRECTS + 1);
    });

    it(`stops at redirect number ${MAX_REDIRECTS + 1}`, async () => {
      const server = await startRedirectChain(MAX_REDIRECTS + 1);

      const result = await fetchWith(
        `http://img.example.test:${server.port}/hop/0`,
      );

      expect(result).toEqual({
        ok: false,
        reason: 'too_many_redirects',
        host: 'img.example.test',
      });
      expect(server.requests.map((r) => r.url)).not.toContain(
        `/hop/${MAX_REDIRECTS + 1}`,
      );
    });
  });

  describe('failures returned as values', () => {
    it.each([
      404, 500,
    ])('reports http_status for a %i answer', async (status) => {
      const server = await startServer((_req, res) => {
        res.writeHead(status, { 'Content-Type': 'image/png' });
        res.end('not an image');
      });

      const result = await fetchWith(`http://img.example.test:${server.port}/`);

      expect(result).toEqual({
        ok: false,
        reason: 'http_status',
        host: 'img.example.test',
      });
    });

    it.each([
      [
        'switches protocols',
        'HTTP/1.1 101 Switching Protocols\r\nUpgrade: x\r\nConnection: Upgrade\r\n\r\n',
      ],
      [
        'closes in the middle of the headers',
        'HTTP/1.1 200 OK\r\nContent-Type: image/png\r\n',
      ],
    ])('reports network_error when the server %s', async (_label, reply) => {
      const port = await startRawServer(reply);

      // Settling only through this signal would reject with TimeoutError
      const result = await fetchWith(`http://img.example.test:${port}/`, {
        signal: AbortSignal.timeout(1000),
      });

      expect(result).toEqual({
        ok: false,
        reason: 'network_error',
        host: 'img.example.test',
      });
    });

    it('reports network_error when the connection is refused', async () => {
      const port = await closedPort();

      const result = await fetchWith(`http://img.example.test:${port}/`);

      expect(result).toEqual({
        ok: false,
        reason: 'network_error',
        host: 'img.example.test',
      });
    });
  });

  describe('abort (10.7, 11.4)', () => {
    it('rejects with TimeoutError when the answer is slower than the timeout', async () => {
      // Never answers
      const server = await startServer(() => {});

      await expect(
        fetchWith(`http://img.example.test:${server.port}/`, {
          signal: AbortSignal.timeout(100),
        }),
      ).rejects.toMatchObject({ name: 'TimeoutError' });
    });

    it('rejects with TimeoutError when name resolution does not finish in time', async () => {
      const hanging: LookupAll = () => new Promise(() => {});

      await expect(
        fetchWith('http://img.example.test/', {
          lookup: hanging,
          signal: AbortSignal.timeout(50),
        }),
      ).rejects.toMatchObject({ name: 'TimeoutError' });
    });

    it('rejects with the abort reason while waiting for the answer', async () => {
      const controller = new AbortController();
      const reason = new Error('job cancelled');
      const server = await startServer(() => controller.abort(reason));

      await expect(
        fetchWith(`http://img.example.test:${server.port}/`, {
          signal: controller.signal,
        }),
      ).rejects.toBe(reason);
    });

    it('rejects with the abort reason without connecting when already aborted', async () => {
      const server = await startServer(servePng);
      const reason = new Error('job cancelled');

      await expect(
        fetchWith(`http://img.example.test:${server.port}/`, {
          signal: AbortSignal.abort(reason),
        }),
      ).rejects.toBe(reason);
      expect(server.requests).toEqual([]);
    });

    it('errors the body stream with the abort reason when aborted after the headers', async () => {
      const controller = new AbortController();
      const reason = new Error('job cancelled');
      const server = await startServer((_req, res) => {
        res.writeHead(200, { 'Content-Type': 'image/png' });
        // Sends part of the body and never finishes it
        res.write('PART');
      });

      const result = expectOk(
        await fetchWith(`http://img.example.test:${server.port}/`, {
          signal: controller.signal,
        }),
      );
      const reading = readAll(result.body);
      controller.abort(reason);

      await expect(reading).rejects.toBe(reason);
    });
  });

  describe('connection setup (9.3)', () => {
    let restoreGlobalProxy: (() => void) | undefined;

    const autoSelectFamily = net.getDefaultAutoSelectFamily();

    afterEach(() => {
      restoreGlobalProxy?.();
      restoreGlobalProxy = undefined;
      net.setDefaultAutoSelectFamily(autoSelectFamily);
    });

    it('connects to the address it checked when Node asks for a single address', async () => {
      // Without autoSelectFamily, Node's lookup call does not ask for all addresses
      net.setDefaultAutoSelectFamily(false);
      const server = await startServer(servePng);
      let calls = 0;
      const lookup: LookupAll = () => {
        calls += 1;
        return Promise.resolve(
          calls === 1 ? [v4('127.0.0.1')] : [v4('127.0.0.2')],
        );
      };

      const result = expectOk(
        await fetchWith(`http://img.example.test:${server.port}/`, {
          isAllowedAddress: () => true,
          lookup,
        }),
      );

      expect(await readAll(result.body)).toBe('PNGDATA');
      expect(server.requests).toHaveLength(1);
    });

    it('does not send the request through a proxy configured for Node', async () => {
      const proxy = await startServer((_req, res) => res.end('via proxy'));
      const server = await startServer(servePng);
      restoreGlobalProxy = http.setGlobalProxyFromEnv({
        // NODE_ENV is required by Next's ProcessEnv typing; Node ignores it here
        NODE_ENV: 'test',
        HTTP_PROXY: `http://127.0.0.1:${proxy.port}`,
      });

      const result = expectOk(
        await fetchWith(`http://img.example.test:${server.port}/`),
      );

      expect(await readAll(result.body)).toBe('PNGDATA');
      expect(proxy.requests).toEqual([]);
    });

    it('verifies the certificate and sends SNI for the original host name over https without a proxy', async () => {
      const certDir = path.resolve(
        import.meta.dirname,
        '../../../../../../resource/certs/localhost',
      );
      const key = readFileSync(path.join(certDir, 'key.pem'));
      const cert = readFileSync(path.join(certDir, 'cert.pem'));
      const sniNames: string[] = [];
      const handled: string[] = [];
      const server = https.createServer(
        {
          key,
          cert,
          SNICallback: (servername, callback) => {
            sniNames.push(servername);
            callback(null, undefined);
          },
        },
        (req, res) => {
          handled.push(req.url ?? '');
          servePng(req, res);
        },
      );
      const port = await listen(server);
      // Through Node's global agent the handshake would go to this proxy instead
      restoreGlobalProxy = http.setGlobalProxyFromEnv({
        NODE_ENV: 'test',
        HTTPS_PROXY: `http://127.0.0.1:${await closedPort()}`,
      });

      // The self-signed test certificate is not trusted, so verification fails
      const result = await fetchWith(`https://img.example.test:${port}/`);

      expect(result).toEqual({
        ok: false,
        reason: 'network_error',
        host: 'img.example.test',
      });
      expect(sniNames).toEqual(['img.example.test']);
      expect(handled).toEqual([]);
    });
  });
});

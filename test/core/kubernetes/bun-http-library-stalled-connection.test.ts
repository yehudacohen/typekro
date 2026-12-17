/**
 * A connection that stalls before the server answers, or after it started answering.
 *
 * Three shapes are covered. An IDLE pooled connection that a load balancer has silently dropped
 * (an NLB forgets a flow after ~350s idle and blackholes whatever is sent on it next), a FRESH
 * connection that is lost on the way (a handshake or request the network swallowed), and a
 * response whose headers arrive and whose body then stops. All look the same to the client: the
 * read hangs for its whole budget unless something sends it again on another connection.
 */
import { describe, expect, it, spyOn } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import * as net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isRequestTimeoutError } from '../../../src/core/deployment/poll-timeout.js';
import { createBunCompatibleCoreV1Api } from '../../../src/core/kubernetes/bun-api-client.js';
import {
  BunCompatibleHttpLibrary,
  type RequestProgress,
  requestPhase,
  TransportTimeoutError,
} from '../../../src/core/kubernetes/bun-http-library.js';
import { getKubernetesClientNode } from '../../../src/core/kubernetes/client-node-runtime.js';

/** What the fake server does with the requests on one connection. */
type ConnectionBehaviour =
  /** Read the request and never answer, never close. */
  | 'blackhole'
  /** Answer after `delayMs` (headers and body together), keeping the connection open. */
  | { readonly delayMs: number }
  /** Send headers at once and the body after `bodyDelayMs`. */
  | { readonly headersThenBodyAfterMs: number }
  /**
   * Send headers and the first `headersThenBodyStallsAfter` bytes of the body (after `afterMs`, at
   * once by default), then nothing more, never close.
   */
  | { readonly headersThenBodyStallsAfter: number; readonly afterMs?: number }
  /** Send headers at once, then the body in `chunks` pieces, one every `everyMs`. */
  | { readonly trickle: { readonly chunks: number; readonly everyMs: number } };

interface FakeServer {
  readonly port: number;
  /** Connections accepted so far. */
  connections(): number;
  /** Connections that have been closed (by either side). */
  closed(): number;
  /** Raw request header blocks received across all connections. */
  requests(): string[];
  close(): Promise<void>;
}

const BODY = '{"kind":"Namespace","metadata":{"name":"demo"}}';
const headersFor = (body: string) =>
  `HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(body)}\r\n\r\n`;
const HEADERS = headersFor(BODY);
/** A body large enough to arrive in many chunks: a Namespace with a long annotation. */
const LARGE_BODY = JSON.stringify({
  kind: 'Namespace',
  metadata: { name: 'demo', annotations: { filler: 'x'.repeat(256 * 1024) } },
});

/**
 * A raw TCP server speaking just enough HTTP/1.1 keep-alive. `behaviour(n)` picks what connection
 * number `n` (0-based) does. With `idleBlackholeMs`, a connection that has been idle that long is
 * forgotten, as a load balancer forgets an idle flow: later requests on it are read and dropped.
 */
async function fakeServer(
  behaviour: (connection: number) => ConnectionBehaviour,
  options: { readonly idleBlackholeMs?: number } = {}
): Promise<FakeServer> {
  let accepted = 0;
  let closed = 0;
  const receivedRequests: string[] = [];
  const sockets = new Set<net.Socket>();
  const server = net.createServer((socket) => {
    const mode = behaviour(accepted++);
    sockets.add(socket);
    socket.on('error', () => undefined); // the client's teardown is expected
    socket.on('close', () => {
      closed++;
      sockets.delete(socket);
    });
    let lastActivity = Date.now();
    let buffered = '';
    socket.on('data', (chunk) => {
      const idleFor = Date.now() - lastActivity;
      lastActivity = Date.now();
      if (options.idleBlackholeMs !== undefined && idleFor >= options.idleBlackholeMs) {
        return; // the flow was forgotten while idle: swallow everything
      }
      buffered += chunk.toString();
      while (buffered.includes('\r\n\r\n')) {
        const headerEnd = buffered.indexOf('\r\n\r\n');
        receivedRequests.push(buffered.slice(0, headerEnd));
        buffered = buffered.slice(headerEnd + 4);
        if (mode === 'blackhole') return;
        if ('delayMs' in mode) {
          setTimeout(() => {
            lastActivity = Date.now();
            socket.write(HEADERS + BODY);
          }, mode.delayMs);
        } else if ('headersThenBodyStallsAfter' in mode) {
          const partial = HEADERS + BODY.slice(0, mode.headersThenBodyStallsAfter);
          if (mode.afterMs === undefined) socket.write(partial);
          else setTimeout(() => !socket.destroyed && socket.write(partial), mode.afterMs);
        } else if ('trickle' in mode) {
          const { chunks, everyMs } = mode.trickle;
          const size = Math.ceil(LARGE_BODY.length / chunks);
          socket.write(headersFor(LARGE_BODY));
          for (let index = 0; index < chunks; index++) {
            setTimeout(
              () => {
                if (!socket.destroyed)
                  socket.write(LARGE_BODY.slice(index * size, (index + 1) * size));
              },
              (index + 1) * everyMs
            );
          }
        } else {
          socket.write(HEADERS);
          setTimeout(() => {
            lastActivity = Date.now();
            socket.write(BODY);
          }, mode.headersThenBodyAfterMs);
        }
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  return {
    port: typeof address === 'object' && address ? address.port : 0,
    connections: () => accepted,
    closed: () => closed,
    requests: () => [...receivedRequests],
    close: () =>
      new Promise<void>((resolve) => {
        for (const socket of sockets) socket.destroy();
        server.close(() => resolve());
      }),
  };
}

function requestContext(port: number, options: { method?: string; query?: string } = {}) {
  return {
    getUrl: () => `http://127.0.0.1:${port}/api/v1/namespaces/demo${options.query ?? ''}`,
    getHttpMethod: () => options.method ?? 'GET',
    getHeaders: () => ({}),
    getBody: () => undefined,
    getAgent: () => undefined,
  };
}

/** Resolve to the settlement, or to {@link HUNG} if the promise has not settled by `watchdogMs`. */
const HUNG = Symbol('never settled');
async function settleWithin(
  promise: Promise<unknown>,
  watchdogMs: number
): Promise<{ outcome: unknown; elapsedMs: number }> {
  const startedAt = Date.now();
  let watchdog: ReturnType<typeof setTimeout> | undefined;
  const outcome = await Promise.race([
    promise.then(
      (value) => value,
      (error: unknown) => error
    ),
    new Promise((resolve) => {
      watchdog = setTimeout(() => resolve(HUNG), watchdogMs);
    }),
  ]);
  if (watchdog) clearTimeout(watchdog);
  return { outcome, elapsedMs: Date.now() - startedAt };
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function send(library: BunCompatibleHttpLibrary, request: ReturnType<typeof requestContext>) {
  return library.send(request as never).toPromise();
}

function statusOf(outcome: unknown): number | undefined {
  return (outcome as { httpStatusCode?: number } | undefined)?.httpStatusCode;
}

async function bodyOf(outcome: unknown): Promise<string> {
  return (outcome as { body: { text(): Promise<string> } }).body.text();
}

/** The library's warning lines, captured. */
function captureWarnings(library: BunCompatibleHttpLibrary): {
  messages: string[];
  restore(): void;
} {
  const logger = Reflect.get(library, 'logger') as { warn(message: string, meta?: unknown): void };
  const messages: string[] = [];
  const spy = spyOn(logger, 'warn').mockImplementation((message: string) => {
    messages.push(message);
  });
  return { messages, restore: () => spy.mockRestore() };
}

describe('an idle connection a load balancer has dropped', () => {
  /**
   * The fake server must reproduce the failure, or the next test proves nothing: on a REUSED
   * connection that sat idle past the cutoff, a request goes out and no answer ever comes back.
   */
  it('blackholes a request sent on a connection after it sat idle', async () => {
    const server = await fakeServer(() => ({ delayMs: 0 }), { idleBlackholeMs: 100 });
    const socket = net.connect(server.port, '127.0.0.1');
    try {
      await new Promise<void>((resolve) => socket.once('connect', () => resolve()));
      const responses: string[] = [];
      socket.on('data', (chunk) => responses.push(chunk.toString()));
      const request = 'GET /api/v1/namespaces/demo HTTP/1.1\r\nHost: x\r\n\r\n';

      socket.write(request);
      await sleep(50);
      expect(responses.join('')).toContain('200 OK');

      responses.length = 0;
      await sleep(150); // idle past the cutoff
      socket.write(request);
      await sleep(300);
      expect(responses).toEqual([]);
    } finally {
      socket.destroy();
      await server.close();
    }
  });

  it('cannot stall a later read, because every request has its own connection', async () => {
    const server = await fakeServer(() => ({ delayMs: 0 }), { idleBlackholeMs: 100 });
    try {
      const library = new BunCompatibleHttpLibrary({ default: 2_000, readHedgeDelay: 0 });

      expect(statusOf(await send(library, requestContext(server.port)))).toBe(200);
      await sleep(250); // idle past the cutoff
      const { outcome, elapsedMs } = await settleWithin(
        send(library, requestContext(server.port)),
        1_500
      );

      expect(outcome).not.toBe(HUNG);
      expect(statusOf(outcome)).toBe(200);
      expect(elapsedMs).toBeLessThan(500);
      expect(server.connections()).toBe(2);
    } finally {
      await server.close();
    }
  });
});

describe('a read whose connection stalls before the server answers', () => {
  it('is answered by a second copy on a new connection, long before the budget', async () => {
    // The first connection swallows the request; every later one answers.
    const server = await fakeServer((n) => (n === 0 ? 'blackhole' : { delayMs: 0 }));
    try {
      const library = new BunCompatibleHttpLibrary({ default: 5_000, readHedgeDelay: 100 });
      const { outcome, elapsedMs } = await settleWithin(
        send(library, requestContext(server.port)),
        3_000
      );

      expect(statusOf(outcome)).toBe(200);
      expect(elapsedMs).toBeGreaterThanOrEqual(90);
      expect(elapsedMs).toBeLessThan(1_000);
      expect(server.connections()).toBe(2);
      // The abandoned first copy is torn down, not left open for its whole budget.
      await sleep(100);
      expect(server.closed()).toBe(2);
    } finally {
      await server.close();
    }
  });

  it('keeps the first copy when it answers after the second was sent but before it', async () => {
    // Slow, not stalled: the first answers at 250ms; the second would take 2s.
    const server = await fakeServer((n) => ({ delayMs: n === 0 ? 250 : 2_000 }));
    try {
      const library = new BunCompatibleHttpLibrary({ default: 5_000, readHedgeDelay: 100 });
      const { outcome, elapsedMs } = await settleWithin(
        send(library, requestContext(server.port)),
        3_000
      );

      expect(statusOf(outcome)).toBe(200);
      expect(elapsedMs).toBeLessThan(1_000);
      expect(server.connections()).toBe(2);
    } finally {
      await server.close();
    }
  });

  it('sends no second copy when the headers arrive in time, however slow the body', async () => {
    const server = await fakeServer(() => ({ headersThenBodyAfterMs: 400 }));
    try {
      const library = new BunCompatibleHttpLibrary({ default: 5_000, readHedgeDelay: 100 });
      expect(statusOf(await send(library, requestContext(server.port)))).toBe(200);
      expect(server.connections()).toBe(1);
    } finally {
      await server.close();
    }
  });

  it('still fails within the read budget, with the request timeout, when every copy stalls', async () => {
    const server = await fakeServer(() => 'blackhole');
    try {
      const library = new BunCompatibleHttpLibrary({ default: 400, readHedgeDelay: 100 });
      const { outcome, elapsedMs } = await settleWithin(
        send(library, requestContext(server.port)),
        3_000
      );

      expect(outcome).not.toBe(HUNG);
      expect(isRequestTimeoutError(outcome)).toBe(true);
      expect((outcome as Error).message).toContain('timed out after 400ms');
      expect(elapsedMs).toBeLessThan(900); // one budget, not two
      expect(server.connections()).toBe(2);
    } finally {
      await server.close();
    }
  });

  it('never duplicates a write', async () => {
    const server = await fakeServer(() => 'blackhole');
    try {
      const library = new BunCompatibleHttpLibrary({ create: 400, readHedgeDelay: 100 });
      const { outcome } = await settleWithin(
        send(library, requestContext(server.port, { method: 'POST' })),
        3_000
      );

      expect(isRequestTimeoutError(outcome)).toBe(true);
      expect(server.connections()).toBe(1);
    } finally {
      await server.close();
    }
  });

  it('never duplicates a watch', async () => {
    const server = await fakeServer(() => 'blackhole');
    try {
      const library = new BunCompatibleHttpLibrary({ readHedgeDelay: 100 });
      const pending = send(library, requestContext(server.port, { query: '?watch=true' }));
      pending.catch(() => undefined);
      await sleep(400);
      expect(server.connections()).toBe(1);
    } finally {
      await server.close();
    }
  });

  it('tears both copies down when the caller aborts', async () => {
    const server = await fakeServer(() => 'blackhole');
    try {
      const library = new BunCompatibleHttpLibrary({ default: 5_000, readHedgeDelay: 100 });
      const controller = new AbortController();
      const request = { ...requestContext(server.port), getSignal: () => controller.signal };
      const pending = settleWithin(library.send(request as never).toPromise(), 3_000);
      await sleep(250); // both copies are in flight
      controller.abort(new Error('converge cancelled'));
      const { outcome, elapsedMs } = await pending;

      expect((outcome as Error).message).toBe('converge cancelled');
      expect(elapsedMs).toBeLessThan(1_000);
      await sleep(100);
      expect(server.connections()).toBe(2);
      expect(server.closed()).toBe(2);
    } finally {
      await server.close();
    }
  });

  it('reuses single-run exec credentials across both copies without re-running the plugin', async () => {
    const server = await fakeServer((n) => (n === 0 ? 'blackhole' : { delayMs: 0 }));
    const directory = mkdtempSync(join(tmpdir(), 'typekro-hedge-exec-'));
    const counterFile = join(directory, 'exec-runs');
    writeFileSync(counterFile, '');
    try {
      const script = [
        "const fs = require('node:fs');",
        'const file = process.env.TYPEKRO_EXEC_COUNTER;',
        "fs.appendFileSync(file, 'run\\n');",
        "const runs = fs.readFileSync(file, 'utf8').trim().split('\\n').length;",
        'process.stdout.write(JSON.stringify({',
        "  apiVersion: 'client.authentication.k8s.io/v1', kind: 'ExecCredential',",
        "  status: { token: 'exec-' + runs, expirationTimestamp: '2000-01-01T00:00:00Z' },",
        '}));',
      ].join('\n');
      const kc = new (getKubernetesClientNode().KubeConfig)();
      kc.loadFromOptions({
        clusters: [
          { name: 'test', server: `http://127.0.0.1:${server.port}`, skipTLSVerify: true },
        ],
        users: [
          {
            name: 'test',
            exec: {
              apiVersion: 'client.authentication.k8s.io/v1',
              command: process.execPath,
              args: ['-e', script],
              env: [{ name: 'TYPEKRO_EXEC_COUNTER', value: counterFile }],
              interactiveMode: 'Never',
            },
          },
        ],
        contexts: [{ name: 'test', cluster: 'test', user: 'test' }],
        currentContext: 'test',
      });

      const api = createBunCompatibleCoreV1Api(kc, { default: 5_000, readHedgeDelay: 100 });
      const ns = await api.readNamespace({ name: 'demo' });

      expect(ns.metadata?.name).toBe('demo');
      expect(server.connections()).toBe(2);
      const runs = readFileSync(counterFile, 'utf8').split('\n').filter(Boolean).length;
      expect(runs).toBe(1);
      expect(server.requests().length).toBe(2);
      for (const reqHeaders of server.requests()) {
        expect(reqHeaders).toMatch(/authorization:\s*Bearer exec-1/i);
      }
    } finally {
      await server.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('shares the remaining budget after TLS/auth across both hedged copies', async () => {
    const server = await fakeServer(() => 'blackhole');
    let tlsReads = 0;
    const slowTlsSource = {
      async applyToHTTPSOptions(): Promise<void> {
        tlsReads++;
        await sleep(150);
      },
    };
    try {
      const library = new BunCompatibleHttpLibrary(
        { default: 400, readHedgeDelay: 100 },
        slowTlsSource
      );
      const { outcome, elapsedMs } = await settleWithin(
        send(library, requestContext(server.port)),
        3_000
      );

      expect(outcome).not.toBe(HUNG);
      expect(isRequestTimeoutError(outcome)).toBe(true);
      expect((outcome as Error).message).toContain('timed out after 400ms');
      // 150ms auth + 250ms remaining shared across copy 0 and copy 1 = ~400ms total, not 150 + 400.
      expect(elapsedMs).toBeLessThan(650);
      expect(tlsReads).toBe(1);
      expect(server.connections()).toBe(2);
    } finally {
      await server.close();
    }
  });
});

describe('a read whose response body stalls after the headers arrived', () => {
  it('is completed by a second copy once the body has been idle for the idle delay', async () => {
    // The first connection sends the headers and 10 body bytes, then nothing; later ones answer.
    const server = await fakeServer((n) =>
      n === 0 ? { headersThenBodyStallsAfter: 10 } : { delayMs: 0 }
    );
    try {
      const library = new BunCompatibleHttpLibrary({
        default: 5_000,
        readHedgeDelay: 2_000,
        readBodyIdleHedgeDelay: 150,
      });
      const warnings = captureWarnings(library);
      const { outcome, elapsedMs } = await settleWithin(
        send(library, requestContext(server.port)),
        4_000
      );
      warnings.restore();

      expect(statusOf(outcome)).toBe(200);
      expect(await bodyOf(outcome)).toBe(BODY);
      expect(elapsedMs).toBeGreaterThanOrEqual(140);
      expect(elapsedMs).toBeLessThan(1_500); // well under the 5s budget
      expect(server.connections()).toBe(2);
      expect(warnings.messages.some((m) => m.includes('response body stalled'))).toBe(true);
      expect(warnings.messages.some((m) => m.includes('after 10 bytes'))).toBe(true);
      // The stalled first copy is torn down, not left open for the rest of its budget.
      await sleep(100);
      expect(server.closed()).toBe(2);
    } finally {
      await server.close();
    }
  });

  it('sends no second copy for a large body that keeps arriving, however long it takes', async () => {
    // 20 chunks, one every 40ms: ~800ms in all, more than five idle delays, but never idle.
    const server = await fakeServer(() => ({ trickle: { chunks: 20, everyMs: 40 } }));
    try {
      const library = new BunCompatibleHttpLibrary({
        default: 5_000,
        readHedgeDelay: 2_000,
        readBodyIdleHedgeDelay: 150,
      });
      const warnings = captureWarnings(library);
      const { outcome, elapsedMs } = await settleWithin(
        send(library, requestContext(server.port)),
        4_000
      );
      warnings.restore();

      expect(statusOf(outcome)).toBe(200);
      expect(await bodyOf(outcome)).toBe(LARGE_BODY);
      expect(elapsedMs).toBeGreaterThan(600);
      expect(server.connections()).toBe(1);
      expect(warnings.messages).toEqual([]);
    } finally {
      await server.close();
    }
  });

  it('fails within the read budget with phase=body and the bytes received when both copies stall', async () => {
    const server = await fakeServer(() => ({ headersThenBodyStallsAfter: 12 }));
    try {
      const library = new BunCompatibleHttpLibrary({
        default: 600,
        readHedgeDelay: 0,
        readBodyIdleHedgeDelay: 100,
      });
      const warnings = captureWarnings(library);
      const { outcome, elapsedMs } = await settleWithin(
        send(library, requestContext(server.port)),
        3_000
      );
      warnings.restore();

      expect(outcome).not.toBe(HUNG);
      expect(isRequestTimeoutError(outcome)).toBe(true);
      expect(outcome).toBeInstanceOf(TransportTimeoutError);
      const error = outcome as TransportTimeoutError;
      // Same shape as before: the request timeout, with the full budget.
      expect(error.name).toBe('RequestTimeoutError');
      expect(error.timeoutMs).toBe(600);
      expect(error.message).toContain('timed out after 600ms');
      // Where it stalled: the FIRST copy's diagnostics.
      expect(error.message).toContain('phase=body');
      expect(error.message).toContain('bytesReceived=12');
      expect(error.stall.phase).toBe('body');
      expect(error.stall.bytesReceived).toBe(12);
      expect(error.stall.elapsedMs).toBeGreaterThanOrEqual(590);
      expect(elapsedMs).toBeLessThan(1_100); // one budget, not two
      expect(server.connections()).toBe(2);
      // One warning for the hedge, one per copy for the timeout, each with its phase.
      expect(warnings.messages.filter((m) => m.includes('response body stalled'))).toHaveLength(1);
      expect(warnings.messages.filter((m) => m.includes('phase=body'))).toHaveLength(2);
    } finally {
      await server.close();
    }
  });

  it('reports phase=awaiting-headers for a request that never got an answer', async () => {
    const server = await fakeServer(() => 'blackhole');
    try {
      const library = new BunCompatibleHttpLibrary({
        default: 300,
        readHedgeDelay: 0,
        readBodyIdleHedgeDelay: 0,
      });
      const { outcome } = await settleWithin(send(library, requestContext(server.port)), 3_000);

      expect(outcome).toBeInstanceOf(TransportTimeoutError);
      const error = outcome as TransportTimeoutError;
      expect(error.stall.phase).toBe('awaiting-headers');
      expect(error.stall.bytesReceived).toBe(0);
      expect(error.message).toContain('phase=awaiting-headers bytesReceived=0');
      expect(server.connections()).toBe(1);
    } finally {
      await server.close();
    }
  });

  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
    it(`never duplicates a ${method} whose response body stalls`, async () => {
      const server = await fakeServer(() => ({ headersThenBodyStallsAfter: 5 }));
      try {
        const library = new BunCompatibleHttpLibrary({
          create: 400,
          update: 400,
          delete: 400,
          readHedgeDelay: 100,
          readBodyIdleHedgeDelay: 100,
        });
        const { outcome } = await settleWithin(
          send(library, requestContext(server.port, { method })),
          3_000
        );

        expect(isRequestTimeoutError(outcome)).toBe(true);
        expect((outcome as TransportTimeoutError).stall.phase).toBe('body');
        expect(server.connections()).toBe(1);
      } finally {
        await server.close();
      }
    });
  }

  it('never duplicates a watch whose stream goes quiet', async () => {
    const server = await fakeServer(() => ({ headersThenBodyStallsAfter: 5 }));
    try {
      const library = new BunCompatibleHttpLibrary({
        readHedgeDelay: 100,
        readBodyIdleHedgeDelay: 100,
      });
      const pending = send(library, requestContext(server.port, { query: '?watch=true' }));
      pending.catch(() => undefined);
      await sleep(400);
      expect(server.connections()).toBe(1);
    } finally {
      await server.close();
    }
  });

  it('sends no third copy when the first copy answers late after the no-headers hedge and then stalls', async () => {
    // Copy 1 sends its headers only at 250ms, after the no-headers hedge (100ms) sent copy 2, and
    // then its body stalls; copy 2 is swallowed. The body-idle hedge must not send a third copy.
    const server = await fakeServer((n) =>
      n === 0 ? { headersThenBodyStallsAfter: 10, afterMs: 250 } : 'blackhole'
    );
    try {
      const library = new BunCompatibleHttpLibrary({
        default: 1_200,
        readHedgeDelay: 100,
        readBodyIdleHedgeDelay: 100,
      });
      const warnings = captureWarnings(library);
      const { outcome } = await settleWithin(send(library, requestContext(server.port)), 4_000);
      warnings.restore();

      expect(isRequestTimeoutError(outcome)).toBe(true);
      expect((outcome as TransportTimeoutError).stall.phase).toBe('body');
      expect(server.connections()).toBe(2);
      expect(warnings.messages.filter((m) => m.includes('sending a second copy'))).toHaveLength(1);
      expect(warnings.messages.some((m) => m.includes('response body stalled'))).toBe(false);
    } finally {
      await server.close();
    }
  });

  it('sends no second copy when too little of the budget is left for it to complete', async () => {
    // Budget 1s: the floor is a tenth of it, 100ms. The hedge would fire with ~50ms left.
    const server = await fakeServer(() => 'blackhole');
    try {
      const library = new BunCompatibleHttpLibrary({
        default: 1_000,
        readHedgeDelay: 950,
        readBodyIdleHedgeDelay: 0,
      });
      const { outcome } = await settleWithin(send(library, requestContext(server.port)), 3_000);

      expect(isRequestTimeoutError(outcome)).toBe(true);
      expect(server.connections()).toBe(1);
    } finally {
      await server.close();
    }
  });

  it('can be turned off with readBodyIdleHedgeDelay: 0', async () => {
    const server = await fakeServer((n) =>
      n === 0 ? { headersThenBodyStallsAfter: 10 } : { delayMs: 0 }
    );
    try {
      const library = new BunCompatibleHttpLibrary({
        default: 400,
        readHedgeDelay: 100,
        readBodyIdleHedgeDelay: 0,
      });
      const { outcome } = await settleWithin(send(library, requestContext(server.port)), 3_000);

      expect(isRequestTimeoutError(outcome)).toBe(true);
      expect(server.connections()).toBe(1);
    } finally {
      await server.close();
    }
  });
});

describe('requestPhase', () => {
  const progress = (overrides: Partial<RequestProgress>): RequestProgress => ({
    tls: true,
    connectionEventsReported: true,
    connected: false,
    secured: false,
    written: false,
    responseStarted: false,
    bytesReceived: 0,
    ...overrides,
  });

  it('names each phase of a runtime that reports socket events', () => {
    expect(requestPhase(progress({}))).toBe('connect');
    expect(requestPhase(progress({ connected: true }))).toBe('tls');
    expect(requestPhase(progress({ connected: true, secured: true }))).toBe('request-write');
    expect(requestPhase(progress({ tls: false, connected: true }))).toBe('request-write');
    expect(requestPhase(progress({ connected: true, secured: true, written: true }))).toBe(
      'awaiting-headers'
    );
    expect(
      requestPhase(
        progress({ connected: true, secured: true, written: true, responseStarted: true })
      )
    ).toBe('body');
  });

  it('reports every phase before the headers as awaiting-headers when the runtime cannot tell them apart', () => {
    expect(requestPhase(progress({ connectionEventsReported: false }))).toBe('awaiting-headers');
    expect(requestPhase(progress({ connectionEventsReported: false, written: true }))).toBe(
      'awaiting-headers'
    );
    expect(requestPhase(progress({ connectionEventsReported: false, responseStarted: true }))).toBe(
      'body'
    );
  });
});

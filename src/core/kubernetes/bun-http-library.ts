/**
 * Custom HTTP Library for @kubernetes/client-node that works with Bun
 *
 * This module provides a workaround for Bun's fetch TLS issues:
 * https://github.com/oven-sh/bun/issues/10642
 *
 * The issue: Bun's fetch doesn't reliably honor the TLS configuration (client certificates,
 * skipTLSVerify, etc.) the client passes through its HTTP agent or undici dispatcher.
 *
 * The solution: Read the TLS options from the KubeConfig (`applyToHTTPSOptions`) and pass them
 * directly to https.request.
 */

import * as http from 'node:http';
import * as https from 'node:https';
import type { SecurityAuthentication } from '@kubernetes/client-node/dist/gen/auth/auth.js';
import type {
  HttpLibrary,
  RequestContext,
  ResponseContext,
} from '@kubernetes/client-node/dist/gen/http/http.js';
import { from, type Observable } from '@kubernetes/client-node/dist/gen/rxjsStub.js';
import {
  DEFAULT_HTTP_DELETE_TIMEOUT,
  DEFAULT_HTTP_READ_BODY_IDLE_HEDGE_DELAY,
  DEFAULT_HTTP_READ_HEDGE_DELAY,
  DEFAULT_HTTP_READ_TIMEOUT,
  DEFAULT_HTTP_WATCH_TIMEOUT,
  DEFAULT_HTTP_WRITE_TIMEOUT,
} from '../config/defaults.js';
import { RequestTimeoutError } from '../deployment/poll-timeout.js';
import { getComponentLogger } from '../logging/index.js';

/**
 * Configuration for HTTP request timeouts by operation type.
 *
 * These timeouts apply when running in Bun runtime to prevent requests
 * from hanging indefinitely when the Kubernetes API server doesn't respond
 * (due to webhook delays, network issues, etc.).
 *
 * Timeout values are based on kubectl defaults and operation characteristics:
 * - Watch operations: DISABLED (handled by API server via timeoutSeconds parameter)
 * - Read operations (GET/LIST): Complete quickly
 * - Write operations (CREATE/PATCH/PUT): May trigger webhooks, need longer timeouts
 * - Delete operations: May wait for finalizers, need even longer timeouts
 */
export interface HttpTimeoutConfig {
  /**
   * Timeout for read operations (GET, LIST)
   * @default 30000 (30 seconds) - matches kubectl default
   */
  default?: number;

  /**
   * Timeout for watch operations (long-lived connections with ?watch=true)
   * @default 3600000 (1 hour) - effectively disabled
   * Watch connections are controlled by the Kubernetes API server via timeoutSeconds
   * query parameter. HTTP-level timeouts interfere with EventMonitor reconnection logic.
   */
  watch?: number;

  /**
   * Timeout for create operations (POST)
   * @default 120000 (2 minutes)
   * May trigger admission webhooks for validation, CRD defaults, mutations
   */
  create?: number;

  /**
   * Timeout for update operations (PATCH, PUT)
   * @default 120000 (2 minutes)
   * May trigger admission webhooks for validation, CRD defaults, mutations
   */
  update?: number;

  /**
   * Timeout for delete operations (DELETE)
   * @default 180000 (3 minutes)
   * May wait for finalizers, graceful termination
   */
  delete?: number;

  /**
   * How long a read (GET/HEAD, not a watch) may go without response headers before a second
   * copy of it is sent on a new connection. The first copy is NOT cancelled: both run, the first
   * complete response wins and the other is torn down, and both share the read's `default`
   * budget, so a read still settles within that budget.
   *
   * This rides out a connection that stalls before the server answers — a dropped handshake or a
   * request the network swallowed — which otherwise costs the whole read budget and fails the call.
   * A read that is merely slow (a large LIST) costs one duplicate request and returns as fast as
   * before. Writes and deletes are never duplicated.
   *
   * This covers only a stall BEFORE the headers. A body that stalls after them is covered by
   * {@link readBodyIdleHedgeDelay}, so `readHedgeDelay: 0` alone does not turn hedging off: set
   * both to `0` for that.
   *
   * No second copy is sent when less than a second (or a tenth of the read budget, if that is
   * smaller) is left: it could not complete in time.
   *
   * @default 10000 (10 seconds). `0`, or any value not below `default`, disables this hedge.
   */
  readHedgeDelay?: number;

  /**
   * How long a read's response body may go without receiving a single byte, AFTER its headers
   * arrived, before a second copy of the read is sent on a new connection. As with
   * {@link readHedgeDelay} the first copy keeps running, the first copy to deliver its COMPLETE
   * body wins and the other is torn down, and both share the read's `default` budget.
   *
   * This rides out a connection whose response stalls part-way: the headers land and the body
   * never finishes, which otherwise costs the whole read budget. Idle means no bytes at all — a
   * large or slow body that keeps arriving never triggers it. At most one extra copy is sent per
   * read, whichever of the two hedges fires first. Writes, deletes and watches are never
   * duplicated.
   *
   * No second copy is sent when less than a second (or a tenth of the read budget, if that is
   * smaller) is left: it could not complete in time.
   *
   * @default 5000 (5 seconds). `0`, or any value not below `default`, disables this hedge.
   */
  readBodyIdleHedgeDelay?: number;
}

/**
 * Where a request was when it stalled.
 *
 * - `connect`: the TCP connection had not been established.
 * - `tls`: connected, but the TLS handshake had not completed.
 * - `request-write`: connected, but the request had not been fully written.
 * - `awaiting-headers`: the request was sent and no response headers had arrived. A runtime that
 *   does not report socket connect events (Bun's `node:http`) reports every stall before the
 *   headers as this phase, since it cannot tell the earlier ones apart.
 * - `body`: the headers arrived and the body had not completed.
 */
export type RequestPhase = 'connect' | 'tls' | 'request-write' | 'awaiting-headers' | 'body';

/** What the transport saw of a request that ran out of time. */
export interface RequestStallDiagnostics {
  /** The phase the request was in when its budget ran out. */
  readonly phase: RequestPhase;
  /** Response body bytes received before the budget ran out. */
  readonly bytesReceived: number;
  /** How long the request ran on its connection, in milliseconds. */
  readonly elapsedMs: number;
  /** The peer's address (`socket.remoteAddress`), when the runtime reports it. */
  readonly remoteAddress?: string | undefined;
  /** The peer's port (`socket.remotePort`), when the runtime reports it. */
  readonly remotePort?: number | undefined;
}

/**
 * A request timeout raised by the Bun transport's own timer, with where the request stalled.
 *
 * It is a {@link RequestTimeoutError} with the same `name`, message prefix and `timeoutMs` (the
 * full budget) as before, so every caller and classifier keeps treating it exactly as it did. The
 * message adds one line with the {@link RequestStallDiagnostics}, and `stall` carries them for code.
 */
export class TransportTimeoutError extends RequestTimeoutError {
  /** Where the request was when its budget ran out. */
  readonly stall: RequestStallDiagnostics;
  constructor(message: string, timeoutMs: number, stall: RequestStallDiagnostics) {
    super(message, timeoutMs);
    this.stall = stall;
  }
}

/** One line describing a stalled request, for the timeout error and the warning log. */
export function describeRequestStall(stall: RequestStallDiagnostics): string {
  const remote =
    stall.remoteAddress !== undefined
      ? `${stall.remoteAddress}${stall.remotePort !== undefined ? `:${stall.remotePort}` : ''}`
      : 'unknown';
  return (
    `phase=${stall.phase} bytesReceived=${stall.bytesReceived} ` +
    `elapsedMs=${stall.elapsedMs} remote=${remote}`
  );
}

/**
 * What one request has done so far on its connection. Updated from the request's socket and
 * response events; {@link requestPhase} reads it when the budget runs out.
 */
export interface RequestProgress {
  /** The request goes over TLS, so a `tls` phase exists. */
  readonly tls: boolean;
  /**
   * The runtime reports the socket's `connect` (and `secureConnect`) events. Node does; Bun's
   * `node:http` hands over a socket that never emits them, so the phases before the headers
   * cannot be told apart there.
   */
  connectionEventsReported: boolean;
  connected: boolean;
  secured: boolean;
  /** The request (headers and body) was fully handed to the connection. */
  written: boolean;
  /** The response headers arrived. */
  responseStarted: boolean;
  bytesReceived: number;
  remoteAddress?: string | undefined;
  remotePort?: number | undefined;
}

/** The phase a request is in, from what its connection has reported so far. */
export function requestPhase(progress: RequestProgress): RequestPhase {
  if (progress.responseStarted) return 'body';
  if (!progress.connectionEventsReported) return 'awaiting-headers';
  if (!progress.connected) return 'connect';
  if (progress.tls && !progress.secured) return 'tls';
  if (!progress.written) return 'request-write';
  return 'awaiting-headers';
}

/** TLS options KubeConfig puts on `https.RequestOptions` in `applyToHTTPSOptions`. */
export type AgentTlsOptions = Pick<
  https.RequestOptions,
  'rejectUnauthorized' | 'cert' | 'key' | 'ca' | 'pfx' | 'passphrase' | 'servername' | 'ciphers'
>;

/**
 * The transport dropped before the response was complete.
 *
 * WHY THIS TYPE EXISTS: a request whose socket dies mid-response must REJECT, and must reject as
 * something callers already understand. It is modelled as a {@link RequestTimeoutError} because the
 * caller's situation is identical to a timeout — the call did not return an answer — so gates that
 * fail CLOSED on a wedged call (they must not read "no answer" as "nothing is there") keep working
 * without knowing this class exists. `code` is `ECONNRESET` and the message contains
 * `socket hang up`, the two shapes the transient/retryable classifiers already match on, so a
 * retry loop treats it as the transient transport blip it usually is.
 *
 * NOTE ON `timeoutMs`: nothing here EXPIRED — the socket died with budget to spare, typically in
 * milliseconds out of minutes. The inherited field therefore carries how long the request actually
 * ran ({@link elapsedMs}), never the configured budget, so a log line or a retry heuristic reading
 * it cannot conclude that the deadline was reached.
 */
export class PrematureCloseError extends RequestTimeoutError {
  /** Node's system-error code for a peer-reset socket; transient-error classifiers match on it. */
  readonly code = 'ECONNRESET' as const;
  /** How long the request ran before the transport died. Same value as the inherited `timeoutMs`. */
  readonly elapsedMs: number;
  constructor(method: string, path: string, elapsedMs: number, phase: string, cause?: unknown) {
    super(
      `socket hang up: the connection closed before the response completed (${method} ${path}) — ${phase}.\n` +
        `The connection lasted ${elapsedMs}ms; its budget had not expired.\n` +
        (cause instanceof Error ? `Underlying transport error: ${cause.message}\n` : '') +
        `\n` +
        `The Kubernetes API server, or something between it and this client (load balancer, proxy, ` +
        `NAT gateway), dropped the connection mid-flight. This is usually transient; retry.`,
      elapsedMs
    );
    this.name = 'PrematureCloseError';
    this.elapsedMs = elapsedMs;
    if (cause !== undefined) this.cause = cause;
  }
}

/** The TLS material in request options that `KubeConfig.applyToHTTPSOptions` filled in. */
export function requestTlsOptions(options: https.RequestOptions): AgentTlsOptions {
  const { rejectUnauthorized, cert, key, ca, pfx, passphrase, servername, ciphers } = options;
  return { rejectUnauthorized, cert, key, ca, pfx, passphrase, servername, ciphers };
}

/** The part of a KubeConfig the library reads TLS options from. */
export interface TlsOptionsSource {
  applyToHTTPSOptions(options: https.RequestOptions): Promise<void>;
}

/** What bounds a TLS-source read: the time it may take, the caller's signal, and what it was for. */
export interface TlsSourceDeadline {
  /** How long the read may take, in milliseconds. */
  timeoutMs: number;
  /** The caller's signal. An aborted signal settles the read at once. */
  signal?: AbortSignal | undefined;
  /** What the read was for (e.g. `GET /api/v1/namespaces`), for the timeout message. */
  operation: string;
}

/** The error an aborted signal settles with: its own reason, or a standard AbortError. */
export function abortReason(signal: AbortSignal): unknown {
  return signal.reason ?? new DOMException('The operation was aborted', 'AbortError');
}

/**
 * Fill `options` from the TLS source, within a deadline.
 *
 * `KubeConfig.applyToHTTPSOptions()` can run an exec credential plugin or an auth provider, and
 * either can stall: a plugin waiting on an interactive login, a hung cloud CLI, an unreachable
 * token endpoint. It takes no signal, so it cannot be cancelled. Instead, the caller stops waiting
 * on it: the returned promise rejects with a {@link RequestTimeoutError} once `timeoutMs` passes,
 * or with the abort reason as soon as `signal` aborts. An already-aborted signal rejects without
 * calling the source at all.
 */
export function applyTlsSourceWithin(
  source: TlsOptionsSource,
  options: https.RequestOptions,
  deadline: TlsSourceDeadline
): Promise<void> {
  const { timeoutMs, signal, operation } = deadline;
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortReason(signal));
      return;
    }
    let settled = false;
    const onAbort = () => finish(() => reject(signal ? abortReason(signal) : undefined));
    const finish = (settle: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      settle();
    };
    const timer = setTimeout(
      () =>
        finish(() =>
          reject(
            new RequestTimeoutError(
              `HTTP request timeout: ${operation} timed out after ${timeoutMs}ms while reading ` +
                `the kubeconfig credentials, before the request was sent.\n` +
                `\n` +
                `💡 Possible causes:\n` +
                `  • An exec credential plugin (e.g. a cloud CLI) is hanging or waiting for input\n` +
                `  • An auth provider cannot reach its token endpoint\n` +
                `\n` +
                `✅ Solutions:\n` +
                `  • Run the kubeconfig's credential command by hand and check that it returns\n` +
                `  • Refresh the login it depends on, then retry`,
              timeoutMs
            )
          )
        ),
      timeoutMs
    );
    signal?.addEventListener('abort', onAbort, { once: true });
    let pending: Promise<void>;
    try {
      pending = source.applyToHTTPSOptions(options);
    } catch (error) {
      finish(() => reject(error));
      return;
    }
    pending.then(
      () => finish(resolve),
      (error: unknown) => finish(() => reject(error))
    );
  });
}

/**
 * The caller's AbortSignal, if the request carries one.
 *
 * Called ON the request: in @kubernetes/client-node >= 1.4 `RequestContext.getSignal()` is a
 * prototype method that reads `this.signal`, so a detached call throws "undefined is not an
 * object (evaluating 'this.signal')". (Before 1.4 the method did not exist, which is why a detached
 * `getSignal?.()` used to be a harmless no-op.)
 */
function requestSignal(request: RequestContext): AbortSignal | undefined {
  const getSignal = Reflect.get(request, 'getSignal') as
    | ((this: unknown) => AbortSignal | undefined)
    | undefined;
  return typeof getSignal === 'function' ? getSignal.call(request) : undefined;
}

/** Watch requests are long-lived streams the API server ends (`timeoutSeconds`), not a timer. */
function isWatchUrl(url: string): boolean {
  return url.includes('?watch=true') || url.includes('&watch=true');
}

/** What the auth step produced for one request: its TLS options, and when its budget started. */
interface RequestAuthentication {
  tls: AgentTlsOptions;
  startedAt: number;
}

/**
 * Requests authenticated by {@link BunCompatibleHttpLibrary.securityAuthentication}, so the
 * transport can take their TLS options instead of running the authentication providers again.
 */
const authenticatedRequests = new WeakMap<RequestContext, RequestAuthentication>();

/** How long one request may take, and how much of that is left when the HTTP call starts. */
interface RequestDeadline {
  /** The whole budget for the request, reported in the timeout error. */
  budgetMs: number;
  /** What is left of the budget after the TLS options were read. Arms the HTTP timer. */
  remainingMs: number;
}

/**
 * Default timeout values for Kubernetes API operations
 * Based on kubectl defaults and operation characteristics
 */
const DEFAULT_TIMEOUTS: Required<HttpTimeoutConfig> = {
  default: DEFAULT_HTTP_READ_TIMEOUT,
  watch: DEFAULT_HTTP_WATCH_TIMEOUT, // 1 hour - effectively disabled (API server controls watch timeouts)
  create: DEFAULT_HTTP_WRITE_TIMEOUT, // 2 minutes - write operations with webhooks
  update: DEFAULT_HTTP_WRITE_TIMEOUT, // 2 minutes - write operations with webhooks
  delete: DEFAULT_HTTP_DELETE_TIMEOUT, // 3 minutes - may need to wait for finalizers
  readHedgeDelay: DEFAULT_HTTP_READ_HEDGE_DELAY, // 10 seconds - second copy of a stalled read
  readBodyIdleHedgeDelay: DEFAULT_HTTP_READ_BODY_IDLE_HEDGE_DELAY, // 5 seconds - body stopped flowing
};

/** Per-attempt controls for {@link BunCompatibleHttpLibrary}'s request. */
interface RequestAttempt {
  /** Tears this attempt down when another copy of the same read has already answered. */
  readonly cancel?: AbortSignal;
  /** Called once, when the response headers arrive. */
  readonly onResponseStart?: () => void;
  /** Called for every chunk of the response body, with its size in bytes. */
  readonly onBodyProgress?: (bytes: number) => void;
  /** Which copy of a hedged read this is, for the timeout warning. */
  readonly copy?: 'first' | 'second';
}

/**
 * The least budget a second copy must have left to be worth sending: 1 second, or a tenth of the
 * read budget when that is smaller (so short test budgets still hedge). With less, the copy could
 * not complete before the deadline and would only add load.
 */
function hedgeRemainingFloorMs(budgetMs: number): number {
  return Math.min(1_000, budgetMs / 10);
}

/** Why a hedged read sent its second copy. */
type HedgeKind = 'no-headers' | 'body-idle';

/** When a read sends a second copy. An undefined delay turns that hedge off. */
interface HedgePolicy {
  /** No response headers after this long. */
  readonly headersDelayMs: number | undefined;
  /** Headers arrived, then no body bytes for this long. */
  readonly bodyIdleDelayMs: number | undefined;
}

/** Rejection of a read copy that lost the race to another copy. Never reaches a caller. */
class SupersededAttemptError extends Error {
  constructor() {
    super('superseded: another copy of this read answered first');
    this.name = 'SupersededAttemptError';
  }
}

/**
 * Check if we're running in Bun runtime
 */
export function isBunRuntime(): boolean {
  return typeof Bun !== 'undefined';
}

/**
 * Custom HTTP Library that uses Node's https module directly.
 * This bypasses Bun's fetch which has TLS/agent issues.
 *
 * Use this when running in Bun with kubernetes client to ensure
 * proper TLS certificate handling and request timeouts.
 *
 * @see https://github.com/oven-sh/bun/issues/10642
 */
export class BunCompatibleHttpLibrary implements HttpLibrary {
  private timeouts: Required<HttpTimeoutConfig>;
  private logger = getComponentLogger('bun-http-library');

  private tlsSource: TlsOptionsSource | undefined;

  /**
   * Create a new BunCompatibleHttpLibrary with optional custom timeout configuration
   * @param timeoutConfig - Optional custom timeout values for different operation types
   * @param tlsSource - The KubeConfig whose cluster and user TLS settings each request uses
   */
  constructor(timeoutConfig?: HttpTimeoutConfig, tlsSource?: TlsOptionsSource) {
    this.tlsSource = tlsSource;
    this.timeouts = {
      ...DEFAULT_TIMEOUTS,
      ...timeoutConfig,
    };

    // Log timeout configuration when running in Bun
    if (isBunRuntime()) {
      this.logger.debug('BunCompatibleHttpLibrary initialized with timeouts', {
        default: `${this.timeouts.default}ms`,
        watch: `${this.timeouts.watch}ms`,
        create: `${this.timeouts.create}ms`,
        update: `${this.timeouts.update}ms`,
        delete: `${this.timeouts.delete}ms`,
        readHedgeDelay: `${this.timeouts.readHedgeDelay}ms`,
        readBodyIdleHedgeDelay: `${this.timeouts.readBodyIdleHedgeDelay}ms`,
      });
    }
  }

  public send(request: RequestContext): Observable<ResponseContext> {
    return from(this.sendWithinDeadline(request));
  }

  /**
   * The auth method to configure the API client with, in place of the KubeConfig itself.
   *
   * The generated client authenticates each request through its auth method before handing it to
   * the transport. With the KubeConfig as that method (`applySecurityAuthentication()`) the
   * transport then had to run the authentication providers a SECOND time to get the TLS options
   * (`applyToHTTPSOptions()`), since client-node 2 keeps them in an undici dispatcher it cannot
   * read: an uncached exec plugin ran twice per request, a refreshing provider could put one
   * generation's token on the request and another's client certificate on the connection, and
   * only the second run was inside the request deadline.
   *
   * This method runs the providers once, through `applyToHTTPSOptions()`, inside the request's
   * deadline. It sets the same headers `applySecurityAuthentication()` would (Basic auth, then the
   * providers' headers), and keeps the TLS options for {@link send}, whose deadline starts when
   * this one did.
   */
  public securityAuthentication(): SecurityAuthentication {
    const source = this.tlsSource;
    if (!source) throw new Error('securityAuthentication() needs the KubeConfig as the TLS source');
    return {
      getName: () => 'kubeconfig authentication (Bun transport)',
      applySecurityAuthentication: async (context: RequestContext) => {
        const url = new URL(context.getUrl());
        const method = context.getHttpMethod();
        const signal = requestSignal(context);
        if (signal?.aborted) throw abortReason(signal);

        const startedAt = Date.now();
        const options: https.RequestOptions = {};
        await applyTlsSourceWithin(source, options, {
          timeoutMs: this.authBudgetFor(method, url),
          signal,
          operation: `${method} ${url.pathname}`,
        });
        if (options.auth) {
          const basic = Buffer.from(options.auth).toString('base64');
          context.setHeaderParam('Authorization', `Basic ${basic}`);
        }
        for (const [name, value] of Object.entries(options.headers ?? {})) {
          if (value !== undefined) context.setHeaderParam(name, `${value}`);
        }
        authenticatedRequests.set(context, { tls: requestTlsOptions(options), startedAt });
      },
    };
  }

  /** The budget for reading credentials: the request's, or the read timeout for a watch. */
  private authBudgetFor(method: string, url: URL): number {
    const target = url.toString();
    return isWatchUrl(target) ? this.timeouts.default : this.getTimeoutForRequest(method, target);
  }

  /**
   * One deadline covers the whole request: reading the TLS options AND the HTTP call (including
   * any hedged second copy of a read). Reading the options can run an exec credential plugin, so
   * it is bounded too, runs once before any HTTP attempt, and the HTTP call gets only what is left
   * of the budget. The caller's signal is honoured in both phases, and an already-aborted signal
   * fails before anything starts.
   *
   * Watch requests have no HTTP timer (the API server ends them), so only their TLS read is
   * bounded, by the read timeout.
   */
  private async sendWithinDeadline(request: RequestContext): Promise<ResponseContext> {
    const url = new URL(request.getUrl());
    const method = request.getHttpMethod();
    const signal = requestSignal(request);
    if (signal?.aborted) throw abortReason(signal);

    const watch = isWatchUrl(url.toString());
    const budgetMs = this.authBudgetFor(method, url);
    // Authenticated by securityAuthentication(): the providers already ran, inside this request's
    // deadline, which started then. Otherwise read the TLS options here, inside the deadline.
    const authenticated = authenticatedRequests.get(request);
    authenticatedRequests.delete(request);
    const startedAt = authenticated?.startedAt ?? Date.now();
    const tls =
      authenticated?.tls ?? (await this.resolveTls(signal, budgetMs, `${method} ${url.pathname}`));
    if (watch) return this.makeRequest(request, tls, signal, undefined);

    // When nothing was read, the HTTP call gets the whole budget (not the budget minus a
    // millisecond of scheduling).
    const spentMs = authenticated || this.tlsSource ? Date.now() - startedAt : 0;
    const remainingMs = budgetMs - spentMs;
    if (remainingMs <= 0) throw this.requestTimeoutError(method, url, budgetMs);

    const deadline: RequestDeadline = { budgetMs, remainingMs };
    const upperMethod = method.toUpperCase();
    const idempotentRead = upperMethod === 'GET' || upperMethod === 'HEAD';
    // A delay of 0, or one the budget would expire before, turns that hedge off.
    const enabled = (delayMs: number) =>
      delayMs > 0 && delayMs < remainingMs ? delayMs : undefined;
    const policy: HedgePolicy = {
      headersDelayMs: enabled(this.timeouts.readHedgeDelay),
      bodyIdleDelayMs: enabled(this.timeouts.readBodyIdleHedgeDelay),
    };
    if (idempotentRead && (policy.headersDelayMs || policy.bodyIdleDelayMs)) {
      return this.sendHedged(request, upperMethod, tls, signal, deadline, policy);
    }
    return this.makeRequest(request, tls, signal, deadline);
  }

  /**
   * Send a read, and send a second copy on a new connection when the first one stalls, while the
   * first keeps running. The first copy to deliver its COMPLETE response wins and the other is torn
   * down (its socket destroyed). Two stalls trigger the second copy, whichever comes first:
   *
   * - no response headers after `policy.headersDelayMs` (`readHedgeDelay`);
   * - headers arrived, then no body bytes for `policy.bodyIdleDelayMs` (`readBodyIdleHedgeDelay`).
   *   The idle clock restarts on every chunk, so a large or slow body that keeps arriving never
   *   triggers it: only a body that has stopped moving does.
   *
   * WHY: every request here opens its own connection (see `agent: false` below), and once in a
   * while a fresh connection stalls — before the server answers (the handshake or the request is
   * lost on the path), or after the headers arrived with the body never completing — and the read
   * hangs for its whole budget although the same read on another connection returns in well under
   * a second. Waiting out the budget turned one lost packet into a failed fail-closed gate. A second
   * copy on a new connection takes a new path, and since a read changes nothing, sending it twice
   * is safe. Clearing the hedge when the headers arrived (as the first version did) left the body
   * stall uncovered: the read still sat out its budget.
   *
   * BOUNDS: at most one extra copy per read. Both copies reuse the already-resolved TLS/auth options
   * and share what is left of the request's budget (`deadline.remainingMs`), so the read still
   * settles within `deadline.budgetMs` and never re-runs credential providers. A failure before the
   * second copy exists is returned at once — refused, reset, TLS, abort — because it is an answer,
   * not a stall. Once both exist, the read fails only when both have, and with the FIRST copy's
   * error, so callers keep seeing the same error shapes (a request timeout with the full budget)
   * they did without the second copy.
   */
  private sendHedged(
    request: RequestContext,
    method: string,
    tls: AgentTlsOptions,
    signal: AbortSignal | undefined,
    deadline: RequestDeadline,
    policy: HedgePolicy
  ): Promise<ResponseContext> {
    return new Promise((resolve, reject) => {
      const path = new URL(request.getUrl()).pathname;
      const issuedAt = Date.now();
      const cancels: AbortController[] = [];
      const errors: unknown[] = [];
      let inFlight = 0;
      let settled = false;
      let hedged: HedgeKind | undefined;
      // The first copy's body progress, for the idle clock and the warning.
      let firstCopyBytes = 0;
      let firstCopyLastProgressAt = issuedAt;
      let hedgeTimer: ReturnType<typeof setTimeout> | undefined;
      const clearHedgeTimer = () => {
        if (hedgeTimer) {
          clearTimeout(hedgeTimer);
          hedgeTimer = undefined;
        }
      };

      const finish = (outcome: () => void): void => {
        if (settled) return;
        settled = true;
        clearHedgeTimer();
        for (const cancel of cancels) cancel.abort();
        outcome();
      };

      const sendSecondCopy = (kind: HedgeKind): void => {
        hedgeTimer = undefined;
        const elapsedMs = Date.now() - issuedAt;
        const remainingMs = deadline.remainingMs - elapsedMs;
        if (settled || hedged || signal?.aborted) return;
        if (remainingMs < hedgeRemainingFloorMs(deadline.budgetMs)) {
          this.logger.debug(
            `${method} ${path}: ${kind} stall, but only ${remainingMs}ms of budget left — no second copy`,
            { method, path, hedge: kind, elapsedMs, remainingMs }
          );
          return;
        }
        hedged = kind;
        const meta = { method, path, hedge: kind, elapsedMs, remainingMs };
        if (kind === 'no-headers') {
          this.logger.warn(
            `${method} ${path}: no response headers after ${policy.headersDelayMs}ms — sending a second copy on a new connection`,
            { ...meta, hedgeDelayMs: policy.headersDelayMs }
          );
        } else {
          this.logger.warn(
            `${method} ${path}: the response body stalled (no bytes for ${policy.bodyIdleDelayMs}ms after ${firstCopyBytes} bytes) — sending a second copy on a new connection`,
            { ...meta, bodyIdleHedgeDelayMs: policy.bodyIdleDelayMs, bytesReceived: firstCopyBytes }
          );
        }
        launch(1, remainingMs);
      };

      // One timer for the idle clock, not one per chunk: when it fires it checks how long the body
      // has really been idle, and waits out the rest if a chunk arrived in the meantime.
      const armBodyIdleHedge = (idleDelayMs: number, waitMs: number): void => {
        hedgeTimer = setTimeout(() => {
          const idleForMs = Date.now() - firstCopyLastProgressAt;
          if (idleForMs < idleDelayMs) {
            armBodyIdleHedge(idleDelayMs, idleDelayMs - idleForMs);
            return;
          }
          sendSecondCopy('body-idle');
        }, waitMs);
      };

      const launch = (copy: 0 | 1, remainingMs: number): void => {
        const cancel = new AbortController();
        cancels.push(cancel);
        inFlight++;
        const firstCopyHooks: RequestAttempt = {
          onResponseStart: () => {
            // The headers arrived in time: the no-headers hedge is not needed. The body-idle hedge
            // takes over until the body completes.
            clearHedgeTimer();
            firstCopyLastProgressAt = Date.now();
            const idleDelayMs = policy.bodyIdleDelayMs;
            if (!settled && !hedged && idleDelayMs) armBodyIdleHedge(idleDelayMs, idleDelayMs);
          },
          onBodyProgress: (bytes) => {
            firstCopyBytes += bytes;
            firstCopyLastProgressAt = Date.now();
          },
        };
        this.makeRequest(
          request,
          tls,
          signal,
          { budgetMs: deadline.budgetMs, remainingMs },
          {
            cancel: cancel.signal,
            copy: copy === 0 ? 'first' : 'second',
            ...(copy === 0 ? firstCopyHooks : {}),
          }
        ).then(
          (response) => {
            if (!settled && hedged) {
              const elapsedMs = Date.now() - issuedAt;
              this.logger.warn(
                copy === 0
                  ? `${method} ${path}: the first request completed after ${elapsedMs}ms, ahead of its second copy`
                  : `${method} ${path}: the second copy completed after ${elapsedMs}ms; the first request never completed`,
                { method, path, elapsedMs, hedge: hedged, winner: copy === 0 ? 'first' : 'second' }
              );
            }
            finish(() => resolve(response));
          },
          (error: unknown) => {
            inFlight--;
            errors[copy] = error;
            if (inFlight === 0) finish(() => reject(errors[0] ?? error));
          }
        );
      };

      launch(0, deadline.remainingMs);
      const headersDelayMs = policy.headersDelayMs;
      if (headersDelayMs && !settled) {
        hedgeTimer = setTimeout(() => sendSecondCopy('no-headers'), headersDelayMs);
      }
    });
  }

  /**
   * TLS options from the KubeConfig. The client no longer exposes them on the request (since
   * @kubernetes/client-node 2.0 they live in an undici dispatcher), so they are read here.
   */
  private async resolveTls(
    signal: AbortSignal | undefined,
    timeoutMs: number,
    operation: string
  ): Promise<AgentTlsOptions> {
    if (!this.tlsSource) return {};
    const options: https.RequestOptions = {};
    await applyTlsSourceWithin(this.tlsSource, options, { timeoutMs, signal, operation });
    return requestTlsOptions(options);
  }

  /**
   * A TYPED timeout (not a bare Error). The HTTP timer is armed synchronously as the request is
   * issued, so with equal budgets it fires BEFORE any deadline wrapper around the call and is the
   * error a caller actually sees. A gate that fails open on ordinary failures must be able to tell
   * this apart from "the object does not exist". See `isRequestTimeoutError`.
   */
  private requestTimeoutError(
    method: string,
    url: URL,
    budgetMs: number,
    stall?: RequestStallDiagnostics
  ): RequestTimeoutError {
    const message =
      `HTTP request timeout: ${method} ${url.pathname} timed out after ${budgetMs}ms\n` +
      (stall ? `Stalled at: ${describeRequestStall(stall)}\n` : '') +
      `URL: ${url.toString()}\n` +
      `\n` +
      `💡 Possible causes:\n` +
      `  • Kubernetes API server is not responding\n` +
      `  • Admission webhooks are slow or unavailable\n` +
      `  • Network connectivity issues\n` +
      `  • Request is legitimately slow and timeout is too short\n` +
      `\n` +
      `✅ Solutions:\n` +
      `  • Verify Kubernetes API server is running: kubectl cluster-info\n` +
      `  • Check webhook status: kubectl get validatingwebhookconfigurations\n` +
      `  • Increase timeout via httpTimeouts option if needed\n` +
      `  • For watch operations: timeouts are disabled (API server controls via timeoutSeconds)`;
    return stall
      ? new TransportTimeoutError(message, budgetMs, stall)
      : new RequestTimeoutError(message, budgetMs);
  }

  /**
   * Determine the appropriate timeout for this HTTP request based on
   * the HTTP method and URL parameters
   *
   * @param method - HTTP method (GET, POST, PATCH, DELETE, etc.)
   * @param url - Full request URL
   * @returns Timeout in milliseconds
   */
  private getTimeoutForRequest(method: string, url: string): number {
    // Watch operations are long-lived streaming connections controlled by the
    // Kubernetes API server via timeoutSeconds query parameter. Do NOT set
    // HTTP-level timeouts on watch connections as this interferes with the
    // EventMonitor's reconnection logic and causes AbortError issues.
    if (isWatchUrl(url)) {
      return this.timeouts.watch;
    }

    // Operation-specific timeouts based on HTTP method
    // Increased for complex operations that may involve webhooks/finalizers
    const upperMethod = method.toUpperCase();
    switch (upperMethod) {
      case 'POST':
        return this.timeouts.create;
      case 'PATCH':
      case 'PUT':
        return this.timeouts.update;
      case 'DELETE':
        return this.timeouts.delete;
      default:
        return this.timeouts.default;
    }
  }

  /**
   * Issue the HTTP call. `deadline` is undefined for a watch, which gets no HTTP timer; otherwise
   * the timer is armed with what is left of the request's budget.
   */
  private makeRequest(
    request: RequestContext,
    agentOptions: AgentTlsOptions,
    signal: AbortSignal | undefined,
    deadline: RequestDeadline | undefined,
    attempt: RequestAttempt = {}
  ): Promise<ResponseContext> {
    return new Promise((resolve, reject) => {
      const url = new URL(request.getUrl());
      const method = request.getHttpMethod();
      const isHttps = url.protocol === 'https:';
      const httpModule = isHttps ? https : http;

      const headers = request.getHeaders();
      const body = request.getBody();

      const options: https.RequestOptions = {
        hostname: url.hostname,
        port: url.port || (isHttps ? 443 : 80),
        path: url.pathname + url.search,
        method: method,
        // Disable connection pooling so Bun can exit once requests complete.
        // Reusing the runtime's default agent leaves idle Kubernetes API sockets
        // open after deploy completion, which keeps the CLI process alive.
        agent: false,
        headers: {
          connection: 'close',
          ...headers,
        },
        // Pass TLS options directly instead of using agent
        // This works around Bun's issues with https.Agent
        rejectUnauthorized: agentOptions.rejectUnauthorized ?? true,
        cert: agentOptions.cert,
        key: agentOptions.key,
        ca: agentOptions.ca,
        // Additional TLS options that might be set
        pfx: agentOptions.pfx,
        passphrase: agentOptions.passphrase,
        servername: agentOptions.servername,
        ciphers: agentOptions.ciphers,
      };

      let timeoutId: NodeJS.Timeout | undefined;
      const clearRequestTimeout = () => {
        if (timeoutId) {
          clearTimeout(timeoutId);
          timeoutId = undefined;
        }
      };

      // Detaching the abort listener, if one was attached. Assigned when the signal is wired up
      // below; a no-op until then, so the latch can always call it.
      let detachAbort = (): void => undefined;
      let detachCancel = (): void => undefined;

      // EVERY terminal path goes through here, and the FIRST one wins. Resolve/reject are latched so
      // a socket teardown that emits several events in a row (`aborted`, then `error`, then `close`)
      // cannot settle twice, and — the bug this guards — so no path can disarm the timer WITHOUT
      // settling. Clearing the timer is the guard's job alone; nothing else touches it. Releasing the
      // abort listener belongs here for the same reason: it is per-request state on a signal that
      // usually OUTLIVES the request.
      let settled = false;
      const settle = (finish: () => void): void => {
        if (settled) return;
        settled = true;
        clearRequestTimeout();
        detachAbort();
        detachCancel();
        finish();
      };

      // Bun's `node:http` emits the REQUEST's 'close' as soon as the response headers arrive, long
      // before the body is done (Node emits it after the exchange ends). So 'close' on the request
      // only means "the exchange ended" while no response has begun; once one has, the response's own
      // terminal events are what tell us whether it completed.
      let responseStarted = false;
      // What the connection has done so far, so a timeout can say where it stalled.
      const progress: RequestProgress = {
        tls: isHttps,
        connectionEventsReported: false,
        connected: false,
        secured: false,
        written: false,
        responseStarted: false,
        bytesReceived: 0,
      };
      const recordRemote = (
        socket: { remoteAddress?: string | undefined; remotePort?: number | undefined } | null
      ) => {
        if (socket?.remoteAddress === undefined) return;
        progress.remoteAddress = socket.remoteAddress;
        progress.remotePort = socket.remotePort;
      };
      // The elapsed time, not the budget: a premature close happens with budget to spare, and the
      // error must not read as "the deadline was reached". See {@link PrematureCloseError}.
      const issuedAt = Date.now();
      const failPrematureClose = (phase: string, cause?: unknown) =>
        settle(() =>
          reject(new PrematureCloseError(method, url.pathname, Date.now() - issuedAt, phase, cause))
        );

      const req = httpModule.request(options, (res) => {
        responseStarted = true;
        progress.responseStarted = true;
        recordRemote(res.socket);
        attempt.onResponseStart?.();
        const chunks: Buffer[] = [];

        res.on('data', (chunk: Buffer) => {
          chunks.push(chunk);
          progress.bytesReceived += chunk.length;
          attempt.onBodyProgress?.(chunk.length);
        });

        // The socket died with the body half-delivered. Unhandled, these leave the promise pending
        // FOREVER: 'end' never fires, and the request's 'error' does not fire either.
        res.on('aborted', () => failPrematureClose('the response body was truncated'));
        res.on('error', (err: Error) => failPrematureClose('the response stream failed', err));
        res.on('close', () => failPrematureClose('the response stream closed before it ended'));

        res.on('end', () => {
          const buffer = Buffer.concat(chunks);
          const responseHeaders: Record<string, string> = {};

          // Convert headers to simple object
          for (const [key, value] of Object.entries(res.headers)) {
            if (value) {
              responseHeaders[key] = Array.isArray(value) ? value.join(', ') : value;
            }
          }

          // Create response body with all methods expected by kubernetes client
          // Including getBodyAsAny which is used by KubernetesObjectApi
          const responseBody = {
            text: () => Promise.resolve(buffer.toString('utf-8')),
            binary: () => Promise.resolve(buffer),
          };

          // Create a response context that matches the expected interface
          // KubernetesObjectApi expects getBodyAsAny() method on the response
          const response = {
            httpStatusCode: res.statusCode || 0,
            headers: responseHeaders,
            body: responseBody,
            // Add getBodyAsAny method for KubernetesObjectApi compatibility
            getBodyAsAny: async () => {
              const text = buffer.toString('utf-8');
              try {
                return JSON.parse(text);
              } catch (error: unknown) {
                this.logger.debug('Failed to parse response body as JSON, returning raw text', {
                  err: error,
                });
                return text;
              }
            },
          };

          settle(() => resolve(response as ResponseContext));
        });
      });

      req.on('error', (err) => {
        settle(() => reject(err));
      });

      req.on('socket', (socket) => {
        // Prevent idle client sockets from keeping short-lived CLI processes alive.
        // Bun can keep its HTTP client thread around after requests complete unless
        // the socket is explicitly detached from the event loop.
        socket.unref();
        // Phase tracking. A socket that is still connecting will report `connect` (and, over TLS,
        // `secureConnect`); one that already has a peer is connected. Bun's socket reports neither,
        // so there the phases before the headers stay indistinguishable (see `requestPhase`). The
        // socket lives only as long as this request (`agent: false`), so the listeners do too.
        if (socket.connecting) {
          progress.connectionEventsReported = true;
          socket.once('connect', () => {
            progress.connected = true;
            recordRemote(socket);
          });
          if (isHttps) {
            socket.once('secureConnect', () => {
              progress.secured = true;
            });
          }
        } else if (socket.remoteAddress !== undefined) {
          progress.connectionEventsReported = true;
          progress.connected = true;
          progress.secured = true;
          recordRemote(socket);
        }
      });

      req.on('finish', () => {
        progress.written = true;
      });

      // ⭐ SET HTTP REQUEST TIMEOUT (skip for watch operations)
      // This is critical for preventing requests from hanging indefinitely
      // when the Kubernetes API server doesn't respond (webhooks, network issues).
      // It gets what is left of the request's budget after the TLS options were read, so the two
      // phases together never exceed the budget.
      // Watch operations are handled by the API server via timeoutSeconds parameter
      if (deadline) {
        timeoutId = setTimeout(() => {
          const stall: RequestStallDiagnostics = {
            phase: requestPhase(progress),
            bytesReceived: progress.bytesReceived,
            elapsedMs: Date.now() - issuedAt,
            remoteAddress: progress.remoteAddress,
            remotePort: progress.remotePort,
          };
          this.logger.warn(
            `${method} ${url.pathname}: timed out after ${deadline.budgetMs}ms — ${describeRequestStall(stall)}`,
            {
              method,
              path: url.pathname,
              budgetMs: deadline.budgetMs,
              ...stall,
              ...(attempt.copy ? { copy: attempt.copy } : {}),
            }
          );
          // Settle BEFORE tearing the socket down: `req.destroy()` emits 'error'/'close', and the
          // caller must see the timeout — not the ECONNRESET our own abort produced. The latch makes
          // that teardown a no-op.
          settle(() => reject(this.requestTimeoutError(method, url, deadline.budgetMs, stall)));
          req.destroy();
        }, deadline.remainingMs);

        // Belt and braces for the pre-connect phase. The wall-clock timer above is armed
        // synchronously, so it already covers a DNS or TCP/TLS connect that never completes — but it
        // can only bound the caller's `await`; it cannot guarantee the runtime actually releases a
        // socket still stuck in connect. `setTimeout` on the request tears that socket down from the
        // inside. It is an IDLE timer, so on a live connection it can never fire before the wall
        // clock, which means it never shortens a legitimately slow request.
        req.setTimeout(deadline.remainingMs, () => {
          req.destroy();
        });
      }

      // Handle abort signal (if available - added in newer versions).
      //
      // `{ once: true }` alone is NOT enough to bound the listener's lifetime: it removes the
      // listener when the event FIRES, and the overwhelmingly common case is that it never fires
      // because the request succeeded. A caller's signal typically spans a whole converge — hundreds
      // of requests — so every completed request left its closure (and the `req` it captures)
      // attached, growing the signal's listener list for the life of the operation. Detaching is
      // therefore done by the latch, which every terminal path goes through, with `{ once: true }`
      // kept as belt and braces for the firing case.
      if (signal) {
        const onAbort = () => {
          settle(() => reject(signal.reason ?? new Error('Request aborted')));
          req.destroy();
        };
        // An ALREADY-aborted signal never fires 'abort' again, so a listener alone silently misses
        // it and the request goes out anyway — the exact opposite of what the caller asked for.
        // `send()` rejects a signal that was aborted before it started, but the signal can also
        // trip while the TLS options are read. Reject up front and tear the half-built request down
        // BEFORE `req.end()` puts any bytes on the wire.
        if (signal.aborted) {
          settle(() => reject(abortReason(signal)));
          req.destroy();
        } else {
          signal.addEventListener('abort', onAbort, { once: true });
          detachAbort = () => signal.removeEventListener('abort', onAbort);
        }
      }

      // Another copy of this read answered first (see `sendHedged`): drop this one. Its rejection is
      // swallowed there and never reaches a caller.
      const { cancel } = attempt;
      if (cancel && !settled) {
        const onCancel = () => {
          settle(() => reject(new SupersededAttemptError()));
          req.destroy();
        };
        if (cancel.aborted) {
          onCancel();
        } else {
          cancel.addEventListener('abort', onCancel, { once: true });
          detachCancel = () => cancel.removeEventListener('abort', onCancel);
        }
      }

      // The request ended without the promise having settled. On Bun this fires as soon as the
      // response headers land, so it is only terminal while NO response has started; after that the
      // response's own 'aborted'/'error'/'close' are the terminal events. Either way the timer stays
      // armed until something settles — clearing it here WITHOUT settling was the hang.
      req.on('close', () => {
        if (responseStarted) return;
        failPrematureClose('the socket closed before any response was received');
      });

      // Send body if present.
      //
      // These can throw SYNCHRONOUSLY — `write` rejects a body that is not a string or Buffer with
      // ERR_INVALID_ARG_TYPE, for instance. A throw here escapes the Promise executor, which rejects
      // the promise for us but does NOT run the latch, so the timer would stay armed and hold a
      // short-lived CLI process open for its whole budget after the call had already failed. Route
      // it through the latch instead, and tear the half-issued request down.
      //
      // A signal that was ALREADY aborted has settled the promise and destroyed the request above;
      // there is nothing left to send, and writing to a destroyed request would only raise a
      // spurious ERR_STREAM_DESTROYED. Returning here is also what keeps the promise's contract
      // honest: the server never sees a request the caller had already cancelled.
      if (settled) return;
      try {
        if (body) {
          req.write(body);
        }
        req.end();
      } catch (err) {
        settle(() => reject(err));
        req.destroy();
      }
    });
  }
}

/**
 * Get the appropriate HTTP library based on the runtime environment.
 * Returns BunCompatibleHttpLibrary when running in Bun, otherwise
 * returns undefined to use the default IsomorphicFetchHttpLibrary.
 *
 * @param timeoutConfig - Optional custom timeout configuration for Bun runtime
 * @param tlsSource - The KubeConfig whose cluster and user TLS settings each request uses. Without
 *   it, requests carry no client certificate and use the default CA bundle.
 * @returns BunCompatibleHttpLibrary for Bun, undefined for other runtimes
 */
export function getHttpLibraryForRuntime(
  timeoutConfig?: HttpTimeoutConfig,
  tlsSource?: TlsOptionsSource
): HttpLibrary | undefined {
  if (isBunRuntime()) {
    return new BunCompatibleHttpLibrary(timeoutConfig, tlsSource);
  }
  return undefined;
}

// Re-export types needed for creating custom configurations
export type { HttpLibrary, RequestContext, ResponseContext };

/**
 * Reuse of Kubernetes object API clients across short, repeated cluster reads.
 *
 * A `KubernetesObjectApi` resolves an object's REST path through API discovery
 * (`GET /apis/<group>/<version>`) and caches the answer on the instance. A caller that builds a new
 * client for every read — a drift check per resource, say — pays a discovery request before every
 * object read, and under Bun each of those requests opens a fresh connection. Reusing one client
 * per effective kubeconfig halves the requests and keeps discovery cached for the process.
 *
 * CREDENTIAL SAFETY. The cache key is a fingerprint of everything the client authenticates and
 * connects with: the selected context (its cluster, user and namespace), the full cluster entry
 * (server, CA, TLS settings) and the full user entry INCLUDING inline credentials (token,
 * client certificate and key, basic-auth password, exec and auth-provider settings), plus the
 * HTTP timeout configuration. The caller loads the kubeconfig as it always did (that is local and
 * cheap: no network) and asks the cache for a client; when anything in that material changed — a
 * kubeconfig re-rendered with a rotated bearer token, another context, a `server` override — the
 * fingerprint differs and a new client is built. A cached client therefore never carries a
 * credential the caller's current kubeconfig no longer has.
 *
 * Credentials that live OUTSIDE the kubeconfig entry are not part of the key, and need not be:
 * the client reads them per request. Each request is authenticated through the KubeConfig
 * (`applyToHTTPSOptions`), which re-reads `caFile`/`certFile`/`keyFile` and token files, and runs
 * or refreshes exec and auth-provider credentials when they expire. So a projected service-account
 * token or a rotated certificate file is picked up by the cached client on its next request.
 *
 * Only the fingerprint is kept as the key (a SHA-256 digest), never the credential material.
 */

import { createHash } from 'node:crypto';
import type * as k8s from '@kubernetes/client-node';
import { createBunCompatibleKubernetesObjectApi } from './bun-api-client.js';
import type { HttpTimeoutConfig } from './bun-http-library.js';

/** A cached client and the kubeconfig it authenticates through. */
export interface CachedObjectApiClient {
  /** The kubeconfig the client was built from. Treat as read-only: it is shared. */
  readonly kubeConfig: k8s.KubeConfig;
  /** The object API client. Its discovery cache is shared by every caller with the same key. */
  readonly objectApi: k8s.KubernetesObjectApi;
}

/** Builds an object API client from a kubeconfig and timeouts. */
export type ObjectApiFactory = (
  kubeConfig: k8s.KubeConfig,
  timeouts?: HttpTimeoutConfig
) => k8s.KubernetesObjectApi;

/** JSON with object keys sorted at every level, so equal content always serializes equally. */
function stableStringify(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) => {
    if (item === null || typeof item !== 'object' || Array.isArray(item)) return item;
    return Object.fromEntries(
      Object.entries(item as Record<string, unknown>).sort(([a], [b]) =>
        a < b ? -1 : a > b ? 1 : 0
      )
    );
  });
}

/**
 * A digest of everything a client built from `kubeConfig` connects and authenticates with, plus
 * the HTTP timeouts it is built with. Two kubeconfigs that differ in the selected context, the
 * cluster entry, or the user entry (inline credentials included) get different fingerprints.
 */
export function objectApiClientFingerprint(
  kubeConfig: k8s.KubeConfig,
  timeouts?: HttpTimeoutConfig
): string {
  const contextName = kubeConfig.getCurrentContext();
  const material = {
    contextName,
    context: kubeConfig.getContextObject(contextName) ?? null,
    cluster: kubeConfig.getCurrentCluster() ?? null,
    user: kubeConfig.getCurrentUser() ?? null,
    timeouts: timeouts ?? null,
  };
  return createHash('sha256').update(stableStringify(material), 'utf8').digest('hex');
}

/**
 * Object API clients, one per {@link objectApiClientFingerprint}. Least recently used entries are
 * dropped beyond `maxEntries`, so a long-running process whose token rotates every few minutes
 * does not accumulate clients. Dropping one is harmless: under Bun a client holds no open
 * connections between requests.
 */
export class ObjectApiClientCache {
  private readonly entries = new Map<string, CachedObjectApiClient>();

  constructor(
    private readonly maxEntries = 16,
    private readonly createObjectApi: ObjectApiFactory = createBunCompatibleKubernetesObjectApi
  ) {}

  /**
   * The cached client for this kubeconfig and these timeouts, or a new one built from them. A hit
   * returns the kubeconfig the client was first built from, whose content is identical to
   * `kubeConfig`'s by construction of the key.
   */
  get(kubeConfig: k8s.KubeConfig, timeouts?: HttpTimeoutConfig): CachedObjectApiClient {
    const key = objectApiClientFingerprint(kubeConfig, timeouts);
    const cached = this.entries.get(key);
    if (cached) {
      // Refresh its position: Map iteration order is insertion order.
      this.entries.delete(key);
      this.entries.set(key, cached);
      return cached;
    }
    const client: CachedObjectApiClient = {
      kubeConfig,
      objectApi: this.createObjectApi(kubeConfig, timeouts),
    };
    this.entries.set(key, client);
    while (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
    return client;
  }

  /** How many clients are cached. */
  get size(): number {
    return this.entries.size;
  }

  /** Drop every cached client. */
  clear(): void {
    this.entries.clear();
  }
}

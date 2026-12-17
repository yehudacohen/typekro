/**
 * API discovery shared across short-lived Kubernetes clients.
 *
 * A `KubernetesObjectApi` resolves an object's REST path through API discovery
 * (`GET /apis/<group>/<version>`) and caches the answer on the instance. A caller that builds a new
 * client for every read — a drift check per resource, say — pays a discovery request before every
 * object read, and under Bun each of those requests opens a fresh connection.
 *
 * Sharing the CLIENT would avoid that, but a client carries its KubeConfig, and a KubeConfig owns
 * its credential state: client-node keeps one `ExecAuth`, `FileAuth` and OIDC authenticator per
 * KubeConfig, and `ExecAuth` reuses an exec credential that has no `expirationTimestamp` for as long
 * as the KubeConfig lives. A cached client would therefore keep presenting a token the plugin has
 * since replaced. So only DISCOVERY is shared here: callers keep building a fresh KubeConfig and
 * client per operation, exactly as before, and seed it with the discovery map for its cluster.
 * Discovery results hold no credentials.
 *
 * The map is chosen by the cluster (name, server, CA material, TLS verification) and the context
 * name — never by credentials. A kind missing from the map is discovered again, because client-node
 * re-fetches an `apiVersion` whose cached resource list lacks the kind. A scope's map is also
 * started afresh once it is older than {@link CLUSTER_CAPABILITY_CACHE_TTL_MS} (5 minutes, the
 * same lifetime as the cluster capability cache), so a kind that was removed or changed scope is
 * not resolved from stale data for longer than that.
 */

import type * as k8s from '@kubernetes/client-node';
import { CLUSTER_CAPABILITY_CACHE_TTL_MS, clusterIdentity } from './api-capability.js';
import type { ApiDiscoveryCache } from './bun-api-client.js';

/**
 * Which discovery map a kubeconfig shares: its current cluster's identity plus the context name.
 * `undefined` when the kubeconfig selects no cluster, so nothing is shared.
 */
export function discoveryScope(kubeConfig: k8s.KubeConfig): string | undefined {
  const cluster = clusterIdentity(kubeConfig);
  if (!cluster) return undefined;
  return `${cluster}|${kubeConfig.getCurrentContext()}`;
}

/** Options for {@link SharedApiDiscovery}. */
export interface SharedApiDiscoveryOptions {
  /** How many scopes to keep; least recently used ones are dropped beyond it. Default 16. */
  readonly maxScopes?: number;
  /** How long a scope's map is used before it is started afresh. Default 5 minutes. */
  readonly ttlMs?: number;
  /** The clock, for tests. Default `Date.now`. */
  readonly now?: () => number;
}

/**
 * Discovery maps, one per {@link discoveryScope}. Least recently used scopes are dropped beyond
 * `maxScopes`, and a map older than `ttlMs` is replaced by an empty one; either only costs the next
 * client one discovery request per kind.
 */
export class SharedApiDiscovery {
  private readonly scopes = new Map<
    string,
    { readonly discovery: ApiDiscoveryCache; readonly createdAt: number }
  >();
  private readonly maxScopes: number;
  private readonly ttlMs: number;
  private readonly now: () => number;

  constructor(options: SharedApiDiscoveryOptions = {}) {
    this.maxScopes = options.maxScopes ?? 16;
    this.ttlMs = options.ttlMs ?? CLUSTER_CAPABILITY_CACHE_TTL_MS;
    this.now = options.now ?? Date.now;
  }

  /** The discovery map for this kubeconfig's cluster and context, or `undefined` if it has none. */
  forKubeConfig(kubeConfig: k8s.KubeConfig): ApiDiscoveryCache | undefined {
    const scope = discoveryScope(kubeConfig);
    if (scope === undefined) return undefined;
    const now = this.now();
    const existing = this.scopes.get(scope);
    this.scopes.delete(scope);
    if (existing && now - existing.createdAt < this.ttlMs) {
      // Refresh its position: Map iteration order is insertion order.
      this.scopes.set(scope, existing);
      return existing.discovery;
    }
    const created: ApiDiscoveryCache = {};
    this.scopes.set(scope, { discovery: created, createdAt: now });
    while (this.scopes.size > this.maxScopes) {
      const oldest = this.scopes.keys().next().value;
      if (oldest === undefined) break;
      this.scopes.delete(oldest);
    }
    return created;
  }

  /** How many scopes have a discovery map. */
  get size(): number {
    return this.scopes.size;
  }

  /** Drop every discovery map. */
  clear(): void {
    this.scopes.clear();
  }
}

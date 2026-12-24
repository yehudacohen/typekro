/**
 * Shared API discovery: one map per cluster and context, never keyed by (or holding) credentials.
 */
import { describe, expect, it } from 'bun:test';
import type * as k8s from '@kubernetes/client-node';
import { getKubernetesClientNode } from '../../../src/core/kubernetes/client-node-runtime.js';
import {
  discoveryScope,
  SharedApiDiscovery,
} from '../../../src/core/kubernetes/discovery-cache.js';

interface KubeConfigShape {
  readonly server?: string;
  readonly caData?: string;
  readonly token?: string;
  readonly context?: 'a' | 'b';
}

function kubeConfig(shape: KubeConfigShape = {}): k8s.KubeConfig {
  const kc = new (getKubernetesClientNode().KubeConfig)();
  kc.loadFromOptions({
    clusters: [
      {
        name: 'one',
        server: shape.server ?? 'https://one.example.invalid:6443',
        skipTLSVerify: false,
        ...(shape.caData ? { caData: shape.caData } : {}),
      },
    ],
    users: [
      { name: 'user-a', token: shape.token ?? 'token-1' },
      { name: 'user-b', token: 'token-b' },
    ],
    contexts: [
      { name: 'a', cluster: 'one', user: 'user-a' },
      { name: 'b', cluster: 'one', user: 'user-b' },
    ],
    currentContext: shape.context ?? 'a',
  });
  return kc;
}

/** The map for `kc`, typed loosely so identity assertions read naturally. */
function mapFor(shared: SharedApiDiscovery, kc: k8s.KubeConfig): unknown {
  return shared.forKubeConfig(kc);
}

describe('SharedApiDiscovery', () => {
  it('hands the same map to every kubeconfig for the same cluster and context', () => {
    const shared = new SharedApiDiscovery();
    expect(mapFor(shared, kubeConfig())).toBe(mapFor(shared, kubeConfig()));
  });

  it('is not keyed by credentials: a rotated token keeps the same discovery', () => {
    const shared = new SharedApiDiscovery();
    const before = mapFor(shared, kubeConfig({ token: 'token-1' }));
    expect(mapFor(shared, kubeConfig({ token: 'token-2' }))).toBe(before);
    expect(discoveryScope(kubeConfig({ token: 'secret-value' }))).not.toContain('secret-value');
  });

  it('separates another server, another CA and another context', () => {
    const shared = new SharedApiDiscovery();
    const base = mapFor(shared, kubeConfig());

    expect(mapFor(shared, kubeConfig({ server: 'https://two.example.invalid:6443' }))).not.toBe(
      base
    );
    expect(mapFor(shared, kubeConfig({ caData: 'Y2EtYnVuZGxl' }))).not.toBe(base);
    expect(mapFor(shared, kubeConfig({ context: 'b' }))).not.toBe(base);
  });

  it('drops the least recently used scope beyond its capacity', () => {
    const shared = new SharedApiDiscovery({ maxScopes: 2 });
    const one = mapFor(shared, kubeConfig({ server: 'https://1.example.invalid' }));
    mapFor(shared, kubeConfig({ server: 'https://2.example.invalid' }));
    mapFor(shared, kubeConfig({ server: 'https://1.example.invalid' }));
    mapFor(shared, kubeConfig({ server: 'https://3.example.invalid' })); // evicts 2

    expect(shared.size).toBe(2);
    expect(mapFor(shared, kubeConfig({ server: 'https://1.example.invalid' }))).toBe(one as object);
  });

  it('starts a scope afresh once its map is older than the TTL', () => {
    let clock = 0;
    const shared = new SharedApiDiscovery({ ttlMs: 1_000, now: () => clock });
    const first = mapFor(shared, kubeConfig());
    clock = 999;
    expect(mapFor(shared, kubeConfig())).toBe(first);
    clock = 1_000;
    const renewed = mapFor(shared, kubeConfig());
    expect(renewed).not.toBe(first);
    expect(renewed).toEqual({});
  });

  it('shares nothing for a kubeconfig that selects no cluster', () => {
    const shared = new SharedApiDiscovery();
    const kc = new (getKubernetesClientNode().KubeConfig)();
    expect(mapFor(shared, kc)).toBeUndefined();
    expect(shared.size).toBe(0);
  });
});

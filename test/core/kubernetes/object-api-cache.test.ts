/**
 * One object API client per effective kubeconfig: reused while the kubeconfig's connection and
 * credential material is unchanged, replaced as soon as any of it changes.
 */
import { describe, expect, it } from 'bun:test';
import type * as k8s from '@kubernetes/client-node';
import { getKubernetesClientNode } from '../../../src/core/kubernetes/client-node-runtime.js';
import {
  ObjectApiClientCache,
  objectApiClientFingerprint,
} from '../../../src/core/kubernetes/object-api-cache.js';

interface KubeConfigShape {
  readonly server?: string;
  readonly token?: string;
  readonly context?: 'a' | 'b';
  readonly namespace?: string;
}

/** A kubeconfig with two contexts on two users, selecting `context` (default `a`). */
function kubeConfig(shape: KubeConfigShape = {}): k8s.KubeConfig {
  const kc = new (getKubernetesClientNode().KubeConfig)();
  kc.loadFromOptions({
    clusters: [
      {
        name: 'one',
        server: shape.server ?? 'https://one.example.invalid:6443',
        skipTLSVerify: false,
      },
    ],
    users: [
      { name: 'user-a', token: shape.token ?? 'token-1' },
      { name: 'user-b', token: 'token-b' },
    ],
    contexts: [
      {
        name: 'a',
        cluster: 'one',
        user: 'user-a',
        ...(shape.namespace ? { namespace: shape.namespace } : {}),
      },
      { name: 'b', cluster: 'one', user: 'user-b' },
    ],
    currentContext: shape.context ?? 'a',
  });
  return kc;
}

/** A cache whose factory records each client it builds, instead of building a real one. */
function countingCache(maxEntries?: number) {
  const built: k8s.KubeConfig[] = [];
  const cache = new ObjectApiClientCache(maxEntries, (kc) => {
    built.push(kc);
    return { builtFor: kc } as unknown as k8s.KubernetesObjectApi;
  });
  return { cache, built };
}

describe('ObjectApiClientCache', () => {
  it('returns the same client for the same kubeconfig content, loaded twice', () => {
    const { cache, built } = countingCache();
    const first = cache.get(kubeConfig());
    const second = cache.get(kubeConfig());

    expect(second).toBe(first);
    expect(second.objectApi).toBe(first.objectApi);
    expect(built).toHaveLength(1);
  });

  it('builds a new client when the bearer token was rotated, and hands back the new token', () => {
    const { cache, built } = countingCache();
    const before = cache.get(kubeConfig({ token: 'token-1' }));
    const after = cache.get(kubeConfig({ token: 'token-2' }));

    expect(after).not.toBe(before);
    expect(after.objectApi).not.toBe(before.objectApi);
    expect(after.kubeConfig.getCurrentUser()?.token).toBe('token-2');
    expect(built).toHaveLength(2);
  });

  it('builds a new client for another server', () => {
    const { cache } = countingCache();
    const one = cache.get(kubeConfig({ server: 'https://one.example.invalid:6443' }));
    const two = cache.get(kubeConfig({ server: 'https://two.example.invalid:6443' }));

    expect(two).not.toBe(one);
    expect(two.kubeConfig.getCurrentCluster()?.server).toBe('https://two.example.invalid:6443');
  });

  it('builds a new client for another context, and for another context namespace', () => {
    const { cache } = countingCache();
    const a = cache.get(kubeConfig({ context: 'a' }));
    const b = cache.get(kubeConfig({ context: 'b' }));
    const aWithNamespace = cache.get(kubeConfig({ context: 'a', namespace: 'team' }));

    expect(b).not.toBe(a);
    expect(aWithNamespace).not.toBe(a);
    expect(b.kubeConfig.getCurrentContext()).toBe('b');
  });

  it('builds a new client for other HTTP timeouts', () => {
    const { cache } = countingCache();
    const defaults = cache.get(kubeConfig());
    const custom = cache.get(kubeConfig(), { readBodyIdleHedgeDelay: 1_000 });

    expect(custom).not.toBe(defaults);
    expect(cache.get(kubeConfig(), { readBodyIdleHedgeDelay: 1_000 })).toBe(custom);
  });

  it('serves a returning token again from its own entry, not a newer one', () => {
    const { cache } = countingCache();
    const one = cache.get(kubeConfig({ token: 'token-1' }));
    cache.get(kubeConfig({ token: 'token-2' }));

    expect(cache.get(kubeConfig({ token: 'token-1' }))).toBe(one);
  });

  it('drops the least recently used client beyond its capacity', () => {
    const { cache, built } = countingCache(2);
    const one = cache.get(kubeConfig({ token: 'token-1' }));
    cache.get(kubeConfig({ token: 'token-2' }));
    cache.get(kubeConfig({ token: 'token-1' })); // token-1 is now the most recent
    cache.get(kubeConfig({ token: 'token-3' })); // evicts token-2

    expect(cache.size).toBe(2);
    expect(cache.get(kubeConfig({ token: 'token-1' }))).toBe(one);
    cache.get(kubeConfig({ token: 'token-2' }));
    expect(built).toHaveLength(4); // token-2 had to be built again
  });

  it('keys on a digest that does not contain the credential', () => {
    const fingerprint = objectApiClientFingerprint(kubeConfig({ token: 'secret-token-value' }));

    expect(fingerprint).toMatch(/^[0-9a-f]{64}$/);
    expect(fingerprint).not.toContain('secret-token-value');
  });
});

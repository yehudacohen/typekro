import { describe, expect, it } from 'bun:test';
import * as Diff from 'alchemy/Diff';
import type { Input } from 'alchemy/Input';
import * as Output from 'alchemy/Output';
import * as ProviderMod from 'alchemy/Provider';
import { Effect } from 'effect';
import {
  detectKroResourceIdentityDriftForTest,
  driftCheckConnectionPropsForTest,
  hasUnresolvedKubeConfigOptionsForTest,
  KroResource,
  kroProviderWithHooks,
  shouldReplaceKroResourceIdentityForTest,
  waitForPersistedIdentityDeletionForTest,
} from '../../../src/alchemy/resource-registration.js';
import type { TypeKroResource, TypeKroResourceProps } from '../../../src/alchemy/types.js';
import { PollTimeoutError } from '../../../src/core/deployment/poll-timeout.js';
import type { Enhanced, KubernetesResource } from '../../../src/core/types/kubernetes.js';

type Resource = Enhanced<unknown, unknown>;

const deployed: KubernetesResource = {
  apiVersion: 'v1',
  kind: 'Namespace',
  metadata: {
    name: 'application-system',
    uid: 'uid-1',
    resourceVersion: '10',
  },
  status: { phase: 'Active' },
};

const props = {
  resource: deployed,
  namespace: 'default',
  deploymentStrategy: 'direct',
} as TypeKroResourceProps<Resource>;

const output = {
  ...props,
  deployedResource: deployed,
  ready: true,
  deployedAt: 1,
} as TypeKroResource<Resource>;

describe('Alchemy persisted TypeKro resource drift', () => {
  it('preserves a real no-op across server fields and controller status evolution', async () => {
    await expect(
      detectKroResourceIdentityDriftForTest(props, output, {
        read: async () => ({
          ...deployed,
          metadata: {
            ...deployed.metadata,
            resourceVersion: '11',
            labels: { 'server-owned': 'value' },
          },
          status: {
            phase: 'Active',
            controllerObservation: 'changed-after-readiness',
          },
        }),
      })
    ).resolves.toBeUndefined();
  });

  it('rides out one request timeout on the drift-check GET by re-issuing it once (#213)', async () => {
    // The first request of a freshly constructed client intermittently never completes against a
    // healthy API server. The GET is idempotent: one retry turns a failed converge into a blip.
    let reads = 0;
    await expect(
      detectKroResourceIdentityDriftForTest(props, output, {
        read: async () => {
          reads += 1;
          if (reads === 1) throw new PollTimeoutError('Namespace application-system read', 30_000);
          return { ...deployed, metadata: { ...deployed.metadata, resourceVersion: '11' } };
        },
      })
    ).resolves.toBeUndefined();
    expect(reads).toBe(2);
  });

  it('fails closed with the timeout when the re-issued drift-check GET times out too', async () => {
    let reads = 0;
    const error = (await detectKroResourceIdentityDriftForTest(props, output, {
      read: async () => {
        reads += 1;
        throw new PollTimeoutError('Namespace application-system read', 30_000);
      },
    }).catch((e: unknown) => e)) as Error;
    // Exactly two attempts: the retry is bounded, and a non-404 failure is never drift absence.
    expect(reads).toBe(2);
    expect(error.message).toMatch(
      /Alchemy drift check could not read v1\/Namespace application-system/
    );
    expect(error.message).toMatch(/exceeded its 30000ms request timeout/);
    expect(error.message).toMatch(/already re-issued once/);
  });

  it('does not retry a drift-check read the server answered', async () => {
    let reads = 0;
    await expect(
      detectKroResourceIdentityDriftForTest(props, output, {
        read: async () => {
          reads += 1;
          throw Object.assign(new Error('forbidden'), { statusCode: 403 });
        },
      })
    ).rejects.toThrow(/could not read .*forbidden/);
    expect(reads).toBe(1);
  });

  it('reconciles an object removed behind persisted Alchemy state', async () => {
    await expect(
      detectKroResourceIdentityDriftForTest(props, output, {
        read: async () => {
          throw Object.assign(new Error('not found'), { statusCode: 404 });
        },
      })
    ).resolves.toEqual({ action: 'update' });
  });

  it('reconciles replacement and deletion', async () => {
    await expect(
      detectKroResourceIdentityDriftForTest(props, output, {
        read: async () => ({
          ...deployed,
          metadata: { ...deployed.metadata, uid: 'uid-2' },
        }),
      })
    ).resolves.toEqual({ action: 'update' });

    await expect(
      detectKroResourceIdentityDriftForTest(props, output, {
        read: async () => ({
          ...deployed,
          metadata: {
            ...deployed.metadata,
            deletionTimestamp: new Date('2026-08-02T00:00:00.000Z'),
          },
        }),
      })
    ).resolves.toEqual({ action: 'update' });
  });

  it('waits for a terminating persisted identity to reach 404 before reconciliation', async () => {
    let reads = 0;
    let sleeps = 0;
    await waitForPersistedIdentityDeletionForTest(props, output, undefined, {
      reader: {
        read: async () => {
          reads += 1;
          if (reads === 1) {
            return {
              ...deployed,
              metadata: {
                ...deployed.metadata,
                deletionTimestamp: new Date('2026-08-02T00:00:00.000Z'),
              },
            };
          }
          throw Object.assign(new Error('not found'), { statusCode: 404 });
        },
      },
      sleep: async () => {
        sleeps += 1;
      },
    });
    expect(reads).toBe(2);
    expect(sleeps).toBe(1);
  });

  it('uses a runtime-neutral default wait while a terminating identity disappears', async () => {
    let reads = 0;
    await waitForPersistedIdentityDeletionForTest(props, output, undefined, {
      reader: {
        read: async () => {
          reads += 1;
          if (reads === 1) {
            return {
              ...deployed,
              metadata: {
                ...deployed.metadata,
                deletionTimestamp: new Date('2026-08-02T00:00:00.000Z'),
              },
            };
          }
          throw Object.assign(new Error('not found'), { statusCode: 404 });
        },
      },
      pollIntervalMs: 0,
    });
    expect(reads).toBe(2);
  });

  it('fails rather than reporting success while a persisted identity remains terminating', async () => {
    const owner = {
      apiVersion: 'apps/v1',
      kind: 'Deployment',
      name: 'namespace-owner',
      uid: 'owner-uid',
      controller: true,
    };
    const promise = waitForPersistedIdentityDeletionForTest(
      {
        ...props,
        options: { timeout: 0 },
      },
      output,
      undefined,
      {
        reader: {
          read: async () => ({
            ...deployed,
            metadata: {
              ...deployed.metadata,
              deletionTimestamp: new Date('2026-08-02T00:00:00.000Z'),
              finalizers: ['tests.typekro.dev/hold-termination'],
              ownerReferences: [owner],
            },
          }),
        },
      }
    );
    await expect(promise).rejects.toMatchObject({
      name: 'ResourceReplacementTimeoutError',
      code: 'RESOURCE_REPLACEMENT_TIMEOUT',
      resource: {
        apiVersion: 'v1',
        kind: 'Namespace',
        name: 'application-system',
        uid: 'uid-1',
        deletionTimestamp: '2026-08-02T00:00:00.000Z',
        finalizers: ['tests.typekro.dev/hold-termination'],
        owners: [owner],
      },
      context: {
        resource: {
          uid: 'uid-1',
          finalizers: ['tests.typekro.dev/hold-termination'],
        },
      },
    });
    await expect(promise).rejects.toThrow(
      'blocking finalizers: tests.typekro.dev/hold-termination'
    );
  });

  it('replaces a changed namespace even when a sibling input is unresolved', () => {
    const authored = {
      apiVersion: 'v1',
      kind: 'ConfigMap',
      metadata: { name: 'application-contract' },
    } as unknown as Resource;
    const deployedConfigMap = {
      ...authored,
      metadata: {
        ...authored.metadata,
        namespace: 'default',
        uid: 'uid-config-map',
      },
    } as unknown as Resource;
    const oldProps = {
      resource: authored,
      namespace: 'default',
      deploymentStrategy: 'direct' as const,
    };
    const oldOutput = {
      ...oldProps,
      deployedResource: deployedConfigMap,
      ready: true,
      deployedAt: 1,
    };
    const news: Input<TypeKroResourceProps<Resource>> = {
      ...oldProps,
      namespace: 'replacement-system',
      artifactOutputs: {
        image: {
          digest: Output.asOutput('sha256:pending'),
        },
      },
    };
    expect(Diff.isResolved(news)).toBe(false);
    expect(
      shouldReplaceKroResourceIdentityForTest(oldProps, news, oldOutput)
    ).toBe(true);
  });

  it('defers an unresolved namespace identity decision until reconciliation', () => {
    const news: Input<TypeKroResourceProps<Resource>> = {
      ...props,
      namespace: Output.asOutput('replacement-system'),
    };
    expect(Diff.isResolved(news.namespace)).toBe(false);
    expect(shouldReplaceKroResourceIdentityForTest(props, news)).toBe(false);
  });

  it('does not replace when corrected declaration state matches the persisted live namespace', () => {
    const namespacedResource = {
      apiVersion: 'v1',
      kind: 'ConfigMap',
      metadata: {
        name: 'application-contract',
        namespace: 'application-system',
        uid: 'uid-config',
      },
    } as Resource;
    const legacyProps = {
      resource: namespacedResource,
      namespace: 'default',
      deploymentStrategy: 'direct' as const,
    };
    const persistedOutput = {
      ...legacyProps,
      deployedResource: namespacedResource,
      ready: true,
      deployedAt: 1,
    };
    const corrected = {
      ...legacyProps,
      namespace: 'application-system',
    };

    expect(
      shouldReplaceKroResourceIdentityForTest(legacyProps, corrected, persistedOutput)
    ).toBe(false);
  });

  it('does not mistake a factory namespace for an explicitly namespaced resource identity', () => {
    const namespacedResource = {
      apiVersion: 'v1',
      kind: 'ConfigMap',
      metadata: {
        name: 'cross-namespace-contract',
        namespace: 'application-system',
        uid: 'uid-cross-namespace',
      },
      data: { revision: 'one' },
    } as unknown as Resource;
    const crossNamespaceProps = {
      resource: namespacedResource,
      namespace: 'default',
      deploymentStrategy: 'direct' as const,
    };
    const persistedOutput = {
      ...crossNamespaceProps,
      deployedResource: namespacedResource,
      ready: true,
      deployedAt: 1,
    };
    const updated = {
      ...crossNamespaceProps,
      resource: {
        ...namespacedResource,
        data: { revision: 'two' },
      },
    };

    expect(
      shouldReplaceKroResourceIdentityForTest(
        crossNamespaceProps,
        updated,
        persistedOutput
      )
    ).toBe(false);
  });

  it('does not assign a factory namespace to a cluster-scoped identity', () => {
    const clusterResource = {
      apiVersion: 'v1',
      kind: 'Namespace',
      metadata: {
        name: 'application-system',
        uid: 'uid-cluster-scoped',
      },
    } as Resource;
    const clusterProps = {
      resource: clusterResource,
      namespace: 'default',
      deploymentStrategy: 'direct' as const,
    };
    const persistedOutput = {
      ...clusterProps,
      deployedResource: clusterResource,
      ready: true,
      deployedAt: 1,
    };

    expect(
      shouldReplaceKroResourceIdentityForTest(
        clusterProps,
        { ...clusterProps, namespace: 'other-default' },
        persistedOutput
      )
    ).toBe(false);
  });

  it('fails closed when Kubernetes cannot prove live state', async () => {
    await expect(
      detectKroResourceIdentityDriftForTest(props, output, {
        read: async () => {
          throw Object.assign(new Error('forbidden'), { statusCode: 403 });
        },
      })
    ).rejects.toThrow(
      'Alchemy drift check could not read v1/Namespace application-system: forbidden'
    );
  });

  it('prefers resolved kubeConfigOptions and httpTimeouts from news for drift checks and falls back to olds', () => {
    const staleKubeConfig = {
      cluster: { name: 'example-cluster', server: 'https://cluster.example.test' },
      user: {
        name: 'example-user',
        exec: {
          apiVersion: 'client.authentication.k8s.io/v1beta1',
          command: 'example-cred-helper',
          args: ['--profile', 'expired-profile'],
        },
      },
    };
    const currentKubeConfig = {
      cluster: { name: 'example-cluster', server: 'https://cluster.example.test' },
      user: {
        name: 'example-user',
        exec: {
          apiVersion: 'client.authentication.k8s.io/v1beta1',
          command: 'example-cred-helper',
          args: ['--profile', 'current-profile'],
        },
      },
    };
    const olds = {
      ...props,
      kubeConfigOptions: staleKubeConfig,
      options: { httpTimeouts: { default: 10_000 } },
    } as TypeKroResourceProps<Resource>;

    // Uses news kubeConfigOptions and httpTimeouts while preserving olds identity/metadata.
    const overlaid = driftCheckConnectionPropsForTest(olds, {
      ...olds,
      kubeConfigOptions: currentKubeConfig,
      options: { httpTimeouts: { default: 45_000 } },
    });
    expect(overlaid.kubeConfigOptions).toEqual(currentKubeConfig);
    expect(overlaid.options?.httpTimeouts).toEqual({ default: 45_000 });
    expect(overlaid.resource).toBe(olds.resource);
    expect(overlaid.namespace).toBe(olds.namespace);

    // Changing only kubeConfigOptions never triggers a destructive identity replacement.
    expect(
      shouldReplaceKroResourceIdentityForTest(
        olds,
        { ...olds, kubeConfigOptions: currentKubeConfig },
        output
      )
    ).toBe(false);

    // Falls back to olds.kubeConfigOptions when news omits it.
    const withoutKubeConfig: TypeKroResourceProps<Resource> = {
      resource: deployed as Resource,
      namespace: 'default',
      deploymentStrategy: 'direct',
    };
    expect(driftCheckConnectionPropsForTest(olds, withoutKubeConfig).kubeConfigOptions).toEqual(
      staleKubeConfig
    );
    expect(driftCheckConnectionPropsForTest(olds, undefined)).toBe(olds);

    // Falls back to olds when news.kubeConfigOptions contains an unresolved Alchemy Output
    // at the helper level, while diff() short-circuits to undefined so stale olds credentials
    // are never sent to the cluster.
    const unresolvedKubeConfig = {
      cluster: { name: 'example-cluster', server: 'https://cluster.example.test' },
      user: {
        name: 'example-user',
        exec: {
          apiVersion: 'client.authentication.k8s.io/v1beta1',
          command: '/nonexistent/stale-cred-helper',
          args: ['--profile', Output.asOutput('pending-profile')],
        },
      },
    };
    const unresolvedNews = {
      ...olds,
      kubeConfigOptions: unresolvedKubeConfig,
    } as unknown as Input<TypeKroResourceProps<Resource>>;
    expect(hasUnresolvedKubeConfigOptionsForTest(unresolvedNews)).toBe(true);
    expect(hasUnresolvedKubeConfigOptionsForTest(withoutKubeConfig)).toBe(false);
    expect(hasUnresolvedKubeConfigOptionsForTest({ ...olds, kubeConfigOptions: currentKubeConfig })).toBe(false);
    expect(hasUnresolvedKubeConfigOptionsForTest(undefined)).toBe(false);
    const unresolvedResult = driftCheckConnectionPropsForTest(olds, unresolvedNews);
    expect(unresolvedResult.kubeConfigOptions).toEqual(staleKubeConfig);
  });

  it('short-circuits diff() without calling Kubernetes when news or news.kubeConfigOptions is unresolved', async () => {
    const staleKubeConfig = {
      cluster: { name: 'example-cluster', server: 'https://127.0.0.1:1' },
      user: {
        name: 'example-user',
        exec: {
          apiVersion: 'client.authentication.k8s.io/v1beta1',
          command: '/nonexistent/expired-cred-helper',
          args: ['--profile', 'expired-profile'],
        },
      },
    };
    const olds = {
      ...props,
      kubeConfigOptions: staleKubeConfig,
    } as TypeKroResourceProps<Resource>;
    const unresolvedFieldNews = {
      ...olds,
      kubeConfigOptions: Output.asOutput(staleKubeConfig),
    } as unknown as Input<TypeKroResourceProps<Resource>>;
    const unresolvedWholePropsNews = Output.asOutput(
      olds
    ) as unknown as Input<TypeKroResourceProps<Resource>>;

    expect(hasUnresolvedKubeConfigOptionsForTest(unresolvedWholePropsNews)).toBe(true);

    const diffBase = {
      id: 'example-namespace',
      fqn: 'test/example-namespace',
      instanceId: 'example-namespace-instance',
      oldBindings: [],
      newBindings: [],
      olds,
      output,
    };

    const [fieldResult, wholePropsResult] = await Effect.runPromise(
      Effect.gen(function* () {
        const provider = yield* ProviderMod.findProvider(KroResource);
        if (!provider.diff) throw new Error('Expected KroResource provider diff handler');
        const first = yield* provider.diff({
          ...diffBase,
          news: unresolvedFieldNews,
        });
        const second = yield* provider.diff({
          ...diffBase,
          news: unresolvedWholePropsNews,
        });
        return [first, second] as const;
      }).pipe(Effect.provide(kroProviderWithHooks()))
    );
    expect(fieldResult).toBeUndefined();
    expect(wholePropsResult).toBeUndefined();
  });
});

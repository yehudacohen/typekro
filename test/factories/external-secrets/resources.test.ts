import { describe, expect, it } from 'bun:test';
import { type Type, type } from 'arktype';
import yaml from 'js-yaml';
import {
  isValuesMergeExpression,
  type ValuesMergeExpression,
} from '../../../src/core/aspects/values-merge.js';
import { TypeKroError } from '../../../src/core/errors.js';
import { getMetadataField } from '../../../src/core/metadata/index.js';
import {
  getPortableReadinessStrategy,
  resolvePortableReadinessStrategy,
} from '../../../src/core/readiness/portable-strategies.js';
import { Cel } from '../../../src/core/references/cel.js';
import {
  assertPodIdentityProvider,
  clusterSecretStore,
  clusterSecretStoreConditions,
  clusterSecretStoreNamespaces,
  DEFAULT_EXTERNAL_SECRETS_CHART_VERSION,
  DEFAULT_EXTERNAL_SECRETS_REPOSITORY_URL,
  externalSecret,
  externalSecretReadinessEvaluator,
  externalSecretSyncAttemptedReadinessEvaluator,
  externalSecretSyncedReadinessEvaluator,
  externalSecretsHelmRelease,
  externalSecretsHelmRepository,
  mapExternalSecretsConfigToHelmValues,
  pushSecret,
  pushSecretReadinessEvaluator,
  type SecretStoreSpec,
  secretStore,
} from '../../../src/factories/external-secrets/index.js';
import {
  CLUSTER_SECRET_STORE_CONDITIONS,
  CLUSTER_SECRET_STORE_CONDITIONS_WITH_REGEXES,
} from '../../../src/factories/external-secrets/resources/store-conditions.js';
import { kubernetesComposition } from '../../../src/index.js';
import { admissionErrors, instanceSpecSchema } from '../../utils/kro-admission.js';
import { crd, specErrors } from './crd-schema.js';

const awsSpec = { provider: { aws: { service: 'SecretsManager' as const, region: 'us-east-1' } } };
const clusterSpec = { ...awsSpec, conditions: [{ namespaces: ['app'] }] };

function ready(
  resource: { readinessEvaluator?: (live: unknown) => { ready: boolean } },
  status: unknown
): boolean {
  if (!resource.readinessEvaluator) throw new Error('resource has no readiness evaluator');
  return resource.readinessEvaluator({ status }).ready;
}

describe('ClusterSecretStore and SecretStore', () => {
  it('create v1 stores whose specs match the published CRDs', () => {
    const cluster = clusterSecretStore({ name: 'aws', spec: clusterSpec });
    expect(cluster.apiVersion).toBe('external-secrets.io/v1');
    expect(cluster.kind).toBe('ClusterSecretStore');
    expect(getMetadataField(cluster, 'scope')).toBe('cluster');
    expect(crd('clustersecretstores.external-secrets.io').scope).toBe('Cluster');
    expect(specErrors('clustersecretstores.external-secrets.io', cluster.spec)).toEqual([]);

    const namespaced = secretStore({ name: 'aws', namespace: 'app', spec: awsSpec });
    expect(namespaced.kind).toBe('SecretStore');
    expect(namespaced.metadata.namespace).toBe('app');
    expect(specErrors('secretstores.external-secrets.io', namespaced.spec)).toEqual([]);
  });

  it('authenticate through Pod Identity only: an auth section is refused', () => {
    const withKeys = {
      provider: {
        aws: {
          ...awsSpec.provider.aws,
          auth: { secretRef: { accessKeyIDSecretRef: { name: 'x' } } },
        },
      },
    };
    expect(() => assertPodIdentityProvider(withKeys)).toThrow('EKS Pod Identity');
    expect(() =>
      clusterSecretStore({ name: 'aws', spec: { ...withKeys, conditions: clusterSpec.conditions } })
    ).toThrow('EKS Pod Identity');
    expect(() => assertPodIdentityProvider(awsSpec)).not.toThrow();
  });

  it('are ready only when the Ready condition is True', () => {
    const store = clusterSecretStore({ name: 'aws', spec: clusterSpec });
    expect(ready(store, { conditions: [{ type: 'Ready', status: 'True', reason: 'Valid' }] })).toBe(
      true
    );
    expect(
      ready(store, {
        conditions: [{ type: 'Ready', status: 'False', reason: 'InvalidProviderConfig' }],
      })
    ).toBe(false);
    expect(ready(store, undefined)).toBe(false);
  });

  it('refuses a ClusterSecretStore that any namespace could use', () => {
    const unconditioned = [
      undefined,
      [],
      [{}],
      [{ namespaces: [] }],
      // An empty selector selects every namespace, even beside a name list.
      [{ namespaceSelector: {} }],
      [{ namespaces: ['app'], namespaceSelector: { matchLabels: {} } }],
    ];
    for (const conditions of unconditioned) {
      const spec = conditions === undefined ? awsSpec : { ...awsSpec, conditions };
      let refusal: unknown;
      try {
        clusterSecretStore({ name: 'aws', spec });
      } catch (error) {
        refusal = error;
      }
      expect(refusal).toBeInstanceOf(TypeKroError);
      expect((refusal as TypeKroError).code).toBe('EXTERNAL_SECRETS_CLUSTER_STORE_UNCONDITIONED');
    }
  });

  it('accepts conditions that name namespaces or select them by label', () => {
    for (const conditions of [
      [{ namespaces: ['app'] }],
      [{ namespaceSelector: { matchLabels: { 'secrets.example.com/aws': 'allowed' } } }],
      [{ namespaceSelector: { matchExpressions: [{ key: 'team', operator: 'Exists' }] } }],
    ]) {
      const store = clusterSecretStore({ name: 'aws', spec: { ...awsSpec, conditions } });
      expect(specErrors('clustersecretstores.external-secrets.io', store.spec)).toEqual([]);
    }
  });

  it('refuses namespaceRegexes unless the caller opts in, because .* matches every namespace', () => {
    for (const conditions of [
      [{ namespaceRegexes: ['.*'] }],
      [{ namespaceRegexes: ['^team-a-'] }],
      // A regex grants access whatever the condition's other selectors say.
      [{ namespaces: ['app'], namespaceRegexes: ['.*'] }],
      [{ namespaces: ['app'] }, { namespaceRegexes: ['^team-a-'] }],
    ]) {
      expect(() => clusterSecretStore({ name: 'aws', spec: { ...awsSpec, conditions } })).toThrow(
        /namespaceRegexes are refused unless you opt in/
      );
      const store = clusterSecretStore({
        name: 'aws',
        spec: { ...awsSpec, conditions },
        allowNamespaceRegexes: true,
      });
      expect(specErrors('clustersecretstores.external-secrets.io', store.spec)).toEqual([]);
      expect(store.spec).not.toHaveProperty('allowNamespaceRegexes');
    }
    // The opt-in still refuses a condition that limits nothing.
    expect(() =>
      clusterSecretStore({
        name: 'aws',
        spec: { ...awsSpec, conditions: [{ namespaceRegexes: [] }] },
        allowNamespaceRegexes: true,
      })
    ).toThrow(/limit it to some namespaces/);
  });

  it('the schema check catches a field the CRD does not have', () => {
    expect(
      specErrors('clustersecretstores.external-secrets.io', {
        provider: { aws: { ...awsSpec.provider.aws, regionName: 'x' } },
      })
    ).toContain('$.spec.provider.aws: unknown property regionName (the API server would prune it)');
  });
});

describe('clusterSecretStore with conditions from the composition spec', () => {
  const status = type({ ready: 'boolean' });

  /** A composition passing `pick(spec)` as the store's conditions. */
  function storeComposition(
    schema: Type<object>,
    pick: (spec: never) => unknown,
    allowNamespaceRegexes?: boolean
  ) {
    return kubernetesComposition(
      { name: 'conditioned-store', kind: 'ConditionedStore', spec: schema, status },
      (spec) => {
        clusterSecretStore({
          name: 'aws',
          spec: { ...awsSpec, conditions: pick(spec as never) as typeof clusterSpec.conditions },
          id: 'store',
          ...(allowNamespaceRegexes && { allowNamespaceRegexes }),
        });
        return { ready: true };
      }
    );
  }

  /** Defining the composition runs its body against the schema proxy; then serialize it. */
  function build(
    schema: Type<object>,
    pick: (spec: never) => unknown,
    allowNamespaceRegexes?: boolean
  ): string {
    return storeComposition(schema, pick, allowNamespaceRegexes).toYaml();
  }

  /** The code of the innermost TypeKroError `run` throws, through composition wrappers. */
  function refusalCode(run: () => unknown): string | undefined {
    try {
      run();
    } catch (error) {
      let code: string | undefined;
      for (let cause: unknown = error; cause instanceof Error; cause = cause.cause) {
        if (cause instanceof TypeKroError) code = cause.code;
      }
      return code ?? `untyped: ${String(error)}`;
    }
    return undefined;
  }

  const constrained = type({ conditions: clusterSecretStoreConditions() });
  const fromConditions = (spec: { conditions: unknown }) => spec.conditions;

  describe('a field declared with clusterSecretStoreConditions()', () => {
    const yamlText = build(constrained, fromConditions);

    it('passes the conditions through to the store', () => {
      const rgd = (
        yaml.loadAll(yamlText) as Array<{
          kind: string;
          spec: { resources: Array<{ id: string; template: { spec: { conditions: unknown } } }> };
        }>
      ).find((document) => document?.kind === 'ResourceGraphDefinition');
      const store = rgd?.spec.resources.find((resource) => resource.id === 'store');
      expect(store?.template.spec.conditions).toBe('${schema.spec.conditions}');
    });

    it('admits instances whose conditions each limit the store', () => {
      for (const conditions of [
        [{ namespaces: ['app'] }],
        [{ namespaceSelector: { matchLabels: { 'secrets.example.com/aws': 'allowed' } } }],
        [{ namespaceSelector: { matchExpressions: [{ key: 'team', operator: 'Exists' }] } }],
        [{ namespaces: ['app'] }, { namespaceSelector: { matchLabels: { team: 'a' } } }],
      ]) {
        expect(admissionErrors(yamlText, 'ConditionedStore', { conditions })).toEqual([]);
      }
    });

    it('refuses namespaceRegexes at admission, and in direct mode', () => {
      const rule = `failed rule: ${CLUSTER_SECRET_STORE_CONDITIONS.rule}`;
      const factory = storeComposition(constrained, fromConditions).factory('direct');
      for (const conditions of [
        [{ namespaceRegexes: ['.*'] }],
        [{ namespaces: ['app'], namespaceRegexes: ['.*'] }],
        [{ namespaces: ['app'] }, { namespaceRegexes: ['^team-a-'] }],
      ]) {
        expect(admissionErrors(yamlText, 'ConditionedStore', { conditions })).toEqual([
          `spec.conditions: ${rule}`,
        ]);
        expect(() => factory.toYaml({ conditions })).toThrow(/namespaceRegexes are refused/);
      }
    });

    it('refuses at admission the instances the factory refuses in direct mode', () => {
      const rule = `failed rule: ${CLUSTER_SECRET_STORE_CONDITIONS.rule}`;
      expect(admissionErrors(yamlText, 'ConditionedStore', {})).toEqual([
        'spec.conditions: Required value',
      ]);
      for (const conditions of [
        [],
        [{}],
        [{ namespaces: [] }],
        [{ namespaceSelector: {} }],
        [{ namespaces: ['app'], namespaceSelector: { matchLabels: {} } }],
        [{ namespaces: ['app'] }, {}],
      ]) {
        expect(admissionErrors(yamlText, 'ConditionedStore', { conditions })).toEqual([
          `spec.conditions: ${rule}`,
        ]);
      }
    });

    it('declares each condition as a structured type, so the rule can read its fields', () => {
      const schema = instanceSpecSchema(yamlText, 'ConditionedStore');
      expect(schema.required).toContain('conditions');
      expect(Object.keys(schema.properties?.conditions?.items?.properties ?? {}).sort()).toEqual([
        'namespaceRegexes',
        'namespaceSelector',
        'namespaces',
      ]);
    });

    it('refuses the same conditions in direct mode', async () => {
      const factory = storeComposition(constrained, fromConditions).factory('direct');
      expect(
        (
          yaml.loadAll(factory.toYaml({ conditions: [{ namespaces: ['app'] }] })) as Array<{
            kind?: string;
          }>
        )
          .filter(Boolean)
          .map((document) => document.kind)
      ).toContain('ClusterSecretStore');
      for (const conditions of [[], [{}], [{ namespaceSelector: {} }]]) {
        expect(() => factory.toYaml({ conditions })).toThrow(/limit it to some namespaces/);
      }
    });
  });

  describe('a field declared with clusterSecretStoreConditions({ allowNamespaceRegexes: true })', () => {
    const withRegexes = type({
      conditions: clusterSecretStoreConditions({ allowNamespaceRegexes: true }),
    });
    const yamlText = build(withRegexes, fromConditions, true);

    it('is refused by a store that does not opt in too', () => {
      expect(refusalCode(() => build(withRegexes, fromConditions))).toBe(
        'EXTERNAL_SECRETS_CLUSTER_STORE_UNCONDITIONED'
      );
    });

    it('admits name patterns, at admission and in direct mode', () => {
      const factory = storeComposition(withRegexes, fromConditions, true).factory('direct');
      for (const conditions of [
        [{ namespaceRegexes: ['^team-a-'] }],
        [{ namespaces: ['app'] }, { namespaceRegexes: ['^team-a-'] }],
      ]) {
        expect(admissionErrors(yamlText, 'ConditionedStore', { conditions })).toEqual([]);
        expect(() => factory.toYaml({ conditions })).not.toThrow();
      }
    });

    it('still refuses conditions that limit nothing', () => {
      const rule = `failed rule: ${CLUSTER_SECRET_STORE_CONDITIONS_WITH_REGEXES.rule}`;
      for (const conditions of [
        [],
        [{}],
        [{ namespaceRegexes: [] }],
        [{ namespaceSelector: {} }],
      ]) {
        expect(admissionErrors(yamlText, 'ConditionedStore', { conditions })).toEqual([
          `spec.conditions: ${rule}`,
        ]);
      }
      expect(admissionErrors(yamlText, 'ConditionedStore', {})).toEqual([
        'spec.conditions: Required value',
      ]);
    });

    it('is a different type from the default, which refuses patterns', () => {
      expect(clusterSecretStoreConditions({ allowNamespaceRegexes: true })).toBe(
        clusterSecretStoreConditions({ allowNamespaceRegexes: true })
      );
      expect(clusterSecretStoreConditions({ allowNamespaceRegexes: true })).not.toBe(
        clusterSecretStoreConditions()
      );
    });
  });

  it('accepts a condition whose namespaces come from a field declared with clusterSecretStoreNamespaces()', () => {
    expect(
      refusalCode(() =>
        build(type({ allowed: clusterSecretStoreNamespaces() }), (spec: { allowed: unknown }) => [
          { namespaces: spec.allowed },
        ])
      )
    ).toBeUndefined();
  });

  it('refuses at build time conditions from a field that does not carry the constraint', () => {
    const unguarded: [Type<object>, (spec: never) => unknown][] = [
      // An unconstrained list of conditions: an instance could send [] or [{}].
      [
        type({
          conditions: type({ 'namespaces?': 'string[]', 'namespaceRegexes?': 'string[]' }).array(),
        }),
        fromConditions,
      ],
      // The constrained type on an optional field: an instance could omit it.
      [type({ 'conditions?': clusterSecretStoreConditions() }), fromConditions],
      // An unconstrained namespace list: an instance could send [].
      [
        type({ allowed: 'string[]' }),
        (spec: { allowed: unknown }) => [{ namespaces: spec.allowed }],
      ],
      // A guarded list beside an empty selector, which selects every namespace.
      [
        type({ allowed: clusterSecretStoreNamespaces() }),
        (spec: { allowed: unknown }) => [{ namespaces: spec.allowed, namespaceSelector: {} }],
      ],
      // A selector only known per instance.
      [
        type({ labels: 'Record<string, string>' }),
        (spec: { labels: unknown }) => [{ namespaceSelector: { matchLabels: spec.labels } }],
      ],
      // A CEL expression over the guarded field.
      [
        constrained,
        (spec: { conditions: unknown }) =>
          Cel.expr('has(', spec.conditions, ') ? ', spec.conditions, ' : []'),
      ],
    ];
    for (const [schema, pick] of unguarded) {
      expect(refusalCode(() => build(schema, pick))).toBe(
        'EXTERNAL_SECRETS_CLUSTER_STORE_UNCONDITIONED'
      );
    }
  });
});

describe('a Pod Identity provider from the composition spec', () => {
  const status = type({ ready: 'boolean' });
  const awsProvider = {
    service: "'SecretsManager'",
    region: 'string',
    'role?': 'string',
    'auth?': { 'secretRef?': 'Record<string, unknown>', 'jwt?': 'Record<string, unknown>' },
  } as const;

  type Make = (spec: never) => { provider: unknown };

  /** Define, then render in KRO and direct mode, compositions passing `make(spec)` as a store spec. */
  function stores(schema: Type<object>, make: Make, instance: Record<string, unknown>) {
    const defineWith = (store: 'cluster' | 'namespaced') => () => {
      const composition = kubernetesComposition(
        { name: `${store}-provider-probe`, kind: 'ProviderProbe', spec: schema, status },
        (spec) => {
          const storeSpec = make(spec as never) as unknown as SecretStoreSpec;
          if (store === 'cluster') {
            clusterSecretStore({
              name: 'aws',
              spec: { ...storeSpec, conditions: [{ namespaces: ['app'] }] },
              id: 'store',
            });
          } else {
            secretStore({ name: 'aws', namespace: 'app', spec: storeSpec, id: 'store' });
          }
          return { ready: true };
        }
      );
      composition.toYaml();
      composition.factory('direct').toYaml(instance as never);
    };
    return [defineWith('cluster'), defineWith('namespaced')];
  }

  /** The code of the innermost TypeKroError `run` throws, through composition wrappers. */
  function refusalCode(run: () => unknown): string | undefined {
    try {
      run();
    } catch (error) {
      let code: string | undefined;
      for (let cause: unknown = error; cause instanceof Error; cause = cause.cause) {
        if (cause instanceof TypeKroError) code = cause.code;
      }
      return code ?? `untyped: ${String(error)}`;
    }
    return undefined;
  }

  const concrete = { service: 'SecretsManager', region: 'us-east-1' };

  it('accepts a provider written out with its leaf fields from the spec', () => {
    for (const run of stores(
      type({ region: 'string', role: 'string', prefix: 'string' }),
      (spec: { region: unknown; role: unknown; prefix: unknown }) => ({
        provider: {
          aws: {
            service: 'SecretsManager',
            region: spec.region,
            role: spec.role,
            prefix: spec.prefix,
          },
        },
      }),
      { region: 'us-east-1', role: 'arn:aws:iam::123456789012:role/reader', prefix: 'app/' }
    )) {
      expect(refusalCode(run)).toBeUndefined();
    }
  });

  it('refuses when the composition is built a provider an instance could give an auth section', () => {
    const symbolic: [Type<object>, Make, Record<string, unknown>][] = [
      // The whole AWS provider from a field whose schema has an optional auth.
      [
        type({ aws: awsProvider }),
        (spec: { aws: unknown }) => ({ provider: { aws: spec.aws } }),
        { aws: { ...concrete, auth: { secretRef: { accessKeyIDSecretRef: { name: 'x' } } } } },
      ],
      // The whole provider.
      [
        type({ provider: { aws: awsProvider } }),
        (spec: { provider: unknown }) => ({ provider: spec.provider }),
        { provider: { aws: concrete } },
      ],
      // The whole store spec.
      [
        type({ store: { provider: { aws: awsProvider } } }),
        (spec: { store: unknown }) => spec.store as { provider: unknown },
        { store: { provider: { aws: concrete } } },
      ],
      // An auth section from the spec.
      [
        type({ 'auth?': awsProvider['auth?'] }),
        (spec: { auth: unknown }) => ({ provider: { aws: { ...concrete, auth: spec.auth } } }),
        { auth: { jwt: { serviceAccountRef: { name: 'x' } } } },
      ],
      // Another provider field from the spec.
      [
        type({ extra: 'Record<string, unknown>' }),
        (spec: { extra: unknown }) => ({
          provider: { aws: { ...concrete, secretsManager: spec.extra } },
        }),
        { extra: {} },
      ],
    ];
    const codes = new Set<string | undefined>();
    for (const [schema, make, instance] of symbolic) {
      for (const run of stores(schema, make, instance)) codes.add(refusalCode(run));
    }
    expect([...codes].sort()).toEqual([
      'EXTERNAL_SECRETS_AUTH_NOT_POD_IDENTITY',
      'EXTERNAL_SECRETS_PROVIDER_NOT_CONCRETE',
    ]);
    // Only the auth section itself is refused as auth; every other case is refused as symbolic.
    for (const [schema, make, instance] of symbolic.filter((_, index) => index !== 3)) {
      for (const run of stores(schema, make, instance)) {
        expect(refusalCode(run)).toBe('EXTERNAL_SECRETS_PROVIDER_NOT_CONCRETE');
      }
    }
  });

  it('refuses a concrete auth section or another provider, in both modes', () => {
    const empty = type({ name: 'string' });
    for (const provider of [
      { aws: { ...concrete, auth: { secretRef: { accessKeyIDSecretRef: { name: 'x' } } } } },
      { aws: concrete, vault: { server: 'https://vault.example.com' } },
    ]) {
      for (const run of stores(empty, () => ({ provider }), { name: 'x' })) {
        expect(refusalCode(run)).toBe('EXTERNAL_SECRETS_AUTH_NOT_POD_IDENTITY');
      }
    }
  });
});

describe('ExternalSecret', () => {
  const spec = {
    secretStoreRef: { kind: 'ClusterSecretStore' as const, name: 'aws' },
    refreshInterval: '1h',
    target: { name: 'database', creationPolicy: 'Owner' as const },
    data: [{ secretKey: 'password', remoteRef: { key: 'app/database', property: 'password' } }],
  };

  it('creates a v1 ExternalSecret whose spec matches the published CRD', () => {
    const secret = externalSecret({ name: 'database', namespace: 'app', spec });
    expect(secret.kind).toBe('ExternalSecret');
    expect(secret.metadata.namespace).toBe('app');
    expect(specErrors('externalsecrets.external-secrets.io', secret.spec)).toEqual([]);
  });

  it('is ready once the Secret is synced', () => {
    const secret = externalSecret({ name: 'database', namespace: 'app', spec });
    expect(
      ready(secret, { conditions: [{ type: 'Ready', status: 'True', reason: 'SecretSynced' }] })
    ).toBe(true);
    expect(
      ready(secret, {
        conditions: [{ type: 'Ready', status: 'False', reason: 'SecretSyncedError' }],
      })
    ).toBe(false);
  });

  it('supports refreshPolicy, Orphan/Retain policies, dataFrom, and template options matching the CRD', () => {
    const restore = externalSecret({
      name: 'wildcard-tls-restore',
      namespace: 'gateway',
      id: 'wildcardRestore',
      spec: {
        refreshPolicy: 'CreatedOnce',
        refreshInterval: '1m',
        secretStoreRef: { kind: 'SecretStore', name: 'retained-certs' },
        target: {
          name: 'wildcard-tls',
          creationPolicy: 'Orphan',
          deletionPolicy: 'Retain',
          template: {
            type: 'kubernetes.io/tls',
            engineVersion: 'v2',
            mergePolicy: 'Replace',
            metadata: {
              annotations: { 'cert-manager.io/certificate-name': 'wildcard-tls' },
            },
          },
        },
        data: [
          {
            secretKey: 'tls.crt',
            remoteRef: {
              key: 'certs/wildcard',
              property: 'tls.crt',
              decodingStrategy: 'None',
            },
          },
        ],
        dataFrom: [
          {
            extract: { key: 'certs/extra', conversionStrategy: 'Default' },
            rewrite: [{ regexp: { source: '^TLS_(.*)$', target: '$1' } }],
          },
        ],
      },
    });
    expect(restore.spec.refreshPolicy).toBe('CreatedOnce');
    expect(specErrors('externalsecrets.external-secrets.io', restore.spec)).toEqual([]);
  });

  it('supports AWS SecretStore role, externalID, and secretsManager options matching the CRD', () => {
    const store = secretStore({
      name: 'aws-role',
      namespace: 'app',
      spec: {
        provider: {
          aws: {
            service: 'SecretsManager',
            region: 'us-east-1',
            role: 'arn:aws:iam::123456789012:role/app-reader',
            externalID: 'ext-id-1',
            secretsManager: { recoveryWindowInDays: 7 },
          },
        },
      },
    });
    expect(specErrors('secretstores.external-secrets.io', store.spec)).toEqual([]);
  });

  it('checks syncedResourceVersion generation when metadata.generation is present', () => {
    expect(externalSecretSyncedReadinessEvaluator).toBe(externalSecretReadinessEvaluator);

    const strategy = getPortableReadinessStrategy(externalSecretSyncedReadinessEvaluator);
    expect(strategy).toEqual({
      kind: 'registered',
      id: 'typekro.readiness.external-secrets.external-secret',
      revision: '1',
    });
    const restored = resolvePortableReadinessStrategy(structuredClone(strategy!));

    // Stale syncedResourceVersion generation even though Ready=True
    const stale = {
      metadata: { generation: 3 },
      status: {
        syncedResourceVersion: '2-abc123',
        conditions: [{ type: 'Ready', status: 'True', reason: 'SecretSynced' }],
      },
    };
    expect(externalSecretSyncedReadinessEvaluator(stale)).toEqual({
      ready: false,
      reason: 'SyncedGenerationStale',
      message: 'Synced resource version 2-abc123 predates generation 3.',
    });
    expect(restored?.(stale)).toEqual(externalSecretSyncedReadinessEvaluator(stale));

    // Missing syncedResourceVersion while generation is set
    expect(
      externalSecretSyncedReadinessEvaluator({
        metadata: { generation: 1 },
        status: { conditions: [{ type: 'Ready', status: 'True', reason: 'SecretSynced' }] },
      }).ready
    ).toBe(false);

    // Current syncedResourceVersion generation + Ready=True
    const synced = {
      metadata: { generation: 3 },
      status: {
        syncedResourceVersion: '3-def456',
        conditions: [
          { type: 'Ready', status: 'True', reason: 'SecretSynced', message: 'Secret was synced' },
        ],
      },
    };
    expect(externalSecretSyncedReadinessEvaluator(synced)).toEqual({
      ready: true,
      reason: 'SecretSynced',
      message: 'Secret was synced',
    });
  });

  it('evaluates externalSecretSyncAttemptedReadinessEvaluator as ready on True or False', () => {
    const strategy = getPortableReadinessStrategy(externalSecretSyncAttemptedReadinessEvaluator);
    expect(strategy).toEqual({
      kind: 'registered',
      id: 'typekro.readiness.external-secrets.sync-attempted',
      revision: '1',
    });
    const restored = resolvePortableReadinessStrategy(structuredClone(strategy!));

    const notFound = {
      status: {
        conditions: [
          { type: 'Ready', status: 'False', reason: 'SecretSyncedError', message: 'Not found' },
        ],
      },
    };
    expect(externalSecretSyncAttemptedReadinessEvaluator(notFound)).toEqual({
      ready: true,
      reason: 'SecretSyncedError',
      message: 'Not found',
    });
    expect(restored?.(notFound)).toEqual(externalSecretSyncAttemptedReadinessEvaluator(notFound));

    expect(
      externalSecretSyncAttemptedReadinessEvaluator({
        status: { conditions: [{ type: 'Ready', status: 'True', reason: 'SecretSynced' }] },
      }).ready
    ).toBe(true);
    expect(
      externalSecretSyncAttemptedReadinessEvaluator({
        status: { conditions: [{ type: 'Ready', status: 'Unknown' }] },
      }).ready
    ).toBe(false);
    expect(externalSecretSyncAttemptedReadinessEvaluator({ status: {} })).toEqual({
      ready: false,
      reason: 'SyncNotAttempted',
      message: 'The controller has not yet reported the outcome of its first sync.',
    });
  });
});

describe('PushSecret', () => {
  it('creates an external-secrets.io/v1alpha1 PushSecret with portable readiness', () => {
    const pushed = pushSecret({
      name: 'wildcard-tls-save',
      namespace: 'gateway',
      id: 'wildcardSave',
      spec: {
        refreshInterval: '1h',
        updatePolicy: 'Replace',
        deletionPolicy: 'None',
        secretStoreRefs: [{ kind: 'SecretStore', name: 'retained-certs' }],
        selector: { secret: { name: 'wildcard-tls' } },
        data: [
          {
            match: {
              secretKey: 'tls.crt',
              remoteRef: { remoteKey: 'certs/wildcard', property: 'tls.crt' },
            },
          },
          {
            match: {
              secretKey: 'tls.key',
              remoteRef: { remoteKey: 'certs/wildcard', property: 'tls.key' },
            },
          },
        ],
      },
    });

    expect(pushed.apiVersion).toBe('external-secrets.io/v1alpha1');
    expect(pushed.kind).toBe('PushSecret');
    expect(pushed.metadata.name).toBe('wildcard-tls-save');
    expect(pushed.metadata.namespace).toBe('gateway');
    expect(pushed.spec.updatePolicy).toBe('Replace');
    expect(pushed.spec.deletionPolicy).toBe('None');
    expect(pushed.spec.secretStoreRefs).toHaveLength(1);
    expect(pushed.spec.data).toHaveLength(2);
    expect(pushed.readinessEvaluator).toBe(pushSecretReadinessEvaluator);

    const strategy = getPortableReadinessStrategy(pushSecretReadinessEvaluator);
    expect(strategy).toEqual({
      kind: 'registered',
      id: 'typekro.readiness.external-secrets.push-secret',
      revision: '1',
    });
    const restored = resolvePortableReadinessStrategy(structuredClone(strategy!));
    const synced = {
      status: { conditions: [{ type: 'Ready', status: 'True', reason: 'Synced' }] },
    };
    expect(restored?.(synced)).toEqual(pushSecretReadinessEvaluator(synced));
    expect(ready(pushed, synced.status)).toBe(true);
    expect(
      ready(pushed, { conditions: [{ type: 'Ready', status: 'False', reason: 'Errored' }] })
    ).toBe(false);
  });
});

describe('Helm', () => {
  it('uses the official chart repository and pins the chart', () => {
    expect(externalSecretsHelmRepository().spec.url).toBe(DEFAULT_EXTERNAL_SECRETS_REPOSITORY_URL);
    const release = externalSecretsHelmRelease({ name: 'external-secrets' });
    expect(release.spec.chart.spec.chart).toBe('external-secrets');
    expect(release.spec.chart.spec.version).toBe(DEFAULT_EXTERNAL_SECRETS_CHART_VERSION);
    expect(DEFAULT_EXTERNAL_SECRETS_CHART_VERSION).toBe('2.15.0');
  });

  it('names the service account for Pod Identity and keeps the CRDs on uninstall', () => {
    expect(mapExternalSecretsConfigToHelmValues({ serviceAccountName: 'eso' })).toEqual({
      installCRDs: true,
      crds: { annotations: { 'helm.sh/resource-policy': 'keep' } },
      serviceAccount: { create: true, name: 'eso' },
    });
  });

  it('layers caller values without losing the required ones', () => {
    expect(
      mapExternalSecretsConfigToHelmValues({
        serviceAccountName: 'eso',
        values: {
          replicaCount: 2,
          installCRDs: true,
          serviceAccount: { name: 'eso', annotations: { team: 'platform' } },
        },
      })
    ).toEqual({
      crds: { annotations: { 'helm.sh/resource-policy': 'keep' } },
      replicaCount: 2,
      installCRDs: true,
      serviceAccount: { create: true, name: 'eso', annotations: { team: 'platform' } },
    });
  });

  it('refuses raw values that override the CRDs or the Pod Identity service account', () => {
    for (const [values, conflicts] of [
      [{ installCRDs: false }, ['installCRDs']],
      [{ serviceAccount: { create: false } }, ['serviceAccount.create']],
      [{ serviceAccount: { name: 'other' } }, ['serviceAccount.name']],
      [{ serviceAccount: 'other' }, ['serviceAccount']],
      [
        { installCRDs: false, serviceAccount: { create: false, name: 'other' } },
        ['installCRDs', 'serviceAccount.create', 'serviceAccount.name'],
      ],
    ] as const) {
      let refusal: unknown;
      try {
        mapExternalSecretsConfigToHelmValues({ serviceAccountName: 'eso', values });
      } catch (error) {
        refusal = error;
      }
      expect(refusal).toBeInstanceOf(TypeKroError);
      expect((refusal as TypeKroError).code).toBe('EXTERNAL_SECRETS_RESERVED_CHART_VALUE');
      expect((refusal as TypeKroError).context).toEqual({ conflicts });
    }
  });

  it('applies the required values last over values only known per instance', () => {
    const perInstance = Cel.expr<Record<string, unknown>>('schema.spec.values');
    const merged = mapExternalSecretsConfigToHelmValues({
      serviceAccountName: 'eso',
      values: perInstance,
    }) as unknown as ValuesMergeExpression;
    expect(isValuesMergeExpression(merged)).toBe(true);
    expect(merged.overlays).toEqual([
      perInstance,
      { installCRDs: true, serviceAccount: { create: true, name: 'eso' } },
    ]);
  });
});

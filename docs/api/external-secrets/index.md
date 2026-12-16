---
title: External Secrets
description: Install External Secrets Operator with Flux and declare typed SecretStore, ClusterSecretStore, and ExternalSecret resources for AWS with EKS Pod Identity
---

# External Secrets

`typekro/external-secrets` installs the
[External Secrets Operator](https://external-secrets.io/) (ESO) through Flux and provides typed
factories for `external-secrets.io/v1` `SecretStore`, `ClusterSecretStore`, and `ExternalSecret`
resources backed by AWS Secrets Manager or AWS Systems Manager Parameter Store using EKS Pod
Identity.

Verified against the official `external-secrets` chart **2.15.0**
(`https://charts.external-secrets.io`). TypeKro creates no AWS resources: the IAM role and EKS Pod
Identity association are [prerequisites](#aws-prerequisites).

## Import

```typescript
import {
  clusterSecretStore,
  externalSecret,
  externalSecretsAws,
  externalSecretsAwsClusterStore,
  pushSecret,
  secretStore,
} from 'typekro/external-secrets';
```

`typekro/external-secrets` is a subpath export only; it is not re-exported from `typekro`.

## Quick Example

```typescript
import { externalSecret, externalSecretsAws } from 'typekro/external-secrets';

const factory = externalSecretsAws.factory('direct', {
  namespace: 'external-secrets',
  waitForReady: true,
});

await factory.deploy({
  name: 'external-secrets',
  region: 'us-east-1',
  serviceAccountName: 'external-secrets',
  storeNamespace: 'payments',
});

const dbCredentials = externalSecret({
  name: 'database',
  namespace: 'payments',
  spec: {
    secretStoreRef: { kind: 'SecretStore', name: 'external-secrets' },
    refreshInterval: '1h',
    target: { name: 'database' },
    data: [
      {
        secretKey: 'password',
        remoteRef: { key: 'payments/database', property: 'password' },
      },
    ],
  },
  id: 'dbCredentials',
});
```

## Available Exports

| Export | Kind | Scope | Description |
| --- | --- | --- | --- |
| `externalSecretsAws` | Composition | Namespace | Controller HelmRelease plus one namespaced `SecretStore` |
| `externalSecretsAwsClusterStore` | Composition | Cluster | Controller HelmRelease plus one namespace-scoped `ClusterSecretStore` |
| `secretStore` | `SecretStore` | Namespace | Typed `external-secrets.io/v1` `SecretStore` (EKS Pod Identity only) |
| `clusterSecretStore` | `ClusterSecretStore` | Cluster | Typed `external-secrets.io/v1` `ClusterSecretStore` with required namespace conditions |
| `externalSecret` | `ExternalSecret` | Namespace | Typed `external-secrets.io/v1` `ExternalSecret` |
| `pushSecret` | `PushSecret` | Namespace | Typed `external-secrets.io/v1alpha1` `PushSecret` |
| `externalSecretsHelmRepository` | `HelmRepository` | Namespace | Flux repository for `https://charts.external-secrets.io` |
| `externalSecretsHelmRelease` | `HelmRelease` | Namespace | Flux release for the `external-secrets` chart |
| `clusterSecretStoreConditions` | Schema helper | — | ArkType schema for composition spec fields passed to `ClusterSecretStore.spec.conditions` |
| `clusterSecretStoreNamespaces` | Schema helper | — | ArkType schema for non-empty namespace name lists in `ClusterSecretStore` conditions |
| `assertPodIdentityProvider` | Validator | — | Rejects non-concrete providers, non-AWS providers, or any `auth` block |
| `mapExternalSecretsConfigToHelmValues` | Helper | — | Merges caller chart values while enforcing reserved controller values |
| `EXTERNAL_SECRETS_RESERVED_CHART_VALUES` | Constant | — | Reserved chart paths (`installCRDs`, `serviceAccount.create`, `serviceAccount.name`) |
| `secretStoreReadinessEvaluator`, `clusterSecretStoreReadinessEvaluator`, `externalSecretReadinessEvaluator`, `externalSecretSyncedReadinessEvaluator`, `externalSecretSyncAttemptedReadinessEvaluator`, `pushSecretReadinessEvaluator` | Readiness | — | Portable readiness evaluators (`Ready` / current synced generation / first-sync-attempted) |
| `EXTERNAL_SECRETS_API_VERSION` | Constant | — | `'external-secrets.io/v1'` |
| `EXTERNAL_SECRETS_PUSH_SECRET_API_VERSION` | Constant | — | `'external-secrets.io/v1alpha1'` |
| `DEFAULT_EXTERNAL_SECRETS_CHART_VERSION` | Constant | — | `'2.15.0'` |
| `EXTERNAL_SECRETS_CHART_NAME` | Constant | — | `'external-secrets'` |
| `DEFAULT_EXTERNAL_SECRETS_REPOSITORY_URL` | Constant | — | `'https://charts.external-secrets.io'` |
| `DEFAULT_EXTERNAL_SECRETS_REPOSITORY_NAME` | Constant | — | `'external-secrets-repo'` |
| `DEFAULT_EXTERNAL_SECRETS_NAMESPACE` | Constant | — | `'external-secrets'` |
| `DEFAULT_EXTERNAL_SECRETS_SERVICE_ACCOUNT` | Constant | — | `'external-secrets'` |
| `ExternalSecretsAwsConfigSchema`, `ExternalSecretsAwsClusterStoreConfigSchema`, `ExternalSecretsAwsStatusSchema` | Schemas | — | ArkType schemas for the two AWS compositions |

## AWS Compositions

Both compositions install the `external-secrets` `HelmRepository` and `HelmRelease` in
`flux-system` (targeting `spec.namespace`, defaulting to `'external-secrets'`), then create an AWS
Secrets Manager store that depends on the controller release.

- Use `externalSecretsAws` by default: it creates a namespaced `SecretStore` in `storeNamespace`,
  limiting access to `ExternalSecret` resources in that single namespace.
- Use `externalSecretsAwsClusterStore` when several namespaces need to share one
  `ClusterSecretStore`: it requires a non-empty `allowedNamespaces` list so the store is never
  open to every namespace.

Deploy either composition in `'direct'` mode when installing from scratch so the HelmRelease (and
its CRDs) are applied before the store. `'kro'` mode requires the ESO CRDs to be installed before
the ResourceGraphDefinition.

### Runtime Spec

| Field | Composition | Default | Description |
| --- | --- | --- | --- |
| `name` | Both | required | Helm release name and default store name |
| `region` | Both | required | AWS region for Secrets Manager |
| `serviceAccountName` | Both | required | Controller ServiceAccount name bound by EKS Pod Identity |
| `storeNamespace` | `externalSecretsAws` | required | Namespace of the created `SecretStore` (DNS-1123 label) |
| `allowedNamespaces` | `externalSecretsAwsClusterStore` | required | Non-empty list of namespace names allowed to use the `ClusterSecretStore` |
| `namespace` | Both | `'external-secrets'` | Target namespace where the controller is installed |
| `version` | Both | `'2.15.0'` | `external-secrets` Helm chart version |
| `storeName` | Both | `name` | Override for the `SecretStore` or `ClusterSecretStore` name |
| `values` | Both | none | Extra Helm chart values; cannot override reserved values below |

### Reserved Chart Values & CRD Retention

`mapExternalSecretsConfigToHelmValues` sets `installCRDs: true`, `serviceAccount.create: true`,
and `serviceAccount.name: serviceAccountName` last, and annotates CRDs with
`helm.sh/resource-policy: keep` so uninstalling the chart does not delete CRDs and every
`ExternalSecret` in the cluster. Passing concrete `values` that conflict with `installCRDs`,
`serviceAccount.create`, or `serviceAccount.name` throws `TypeKroError` with code
`EXTERNAL_SECRETS_RESERVED_CHART_VALUE`.

### Status Contract

Both compositions expose `ExternalSecretsAwsStatus`:

| Field | Type | Description |
| --- | --- | --- |
| `ready` | `boolean` | `true` when both `controllerReady` and `storeReady` are `true` |
| `controllerReady` | `boolean` | `true` when the controller `HelmRelease` is `Ready=True` for its current generation |
| `storeReady` | `boolean` | `true` when the store reports a `Ready=True` condition |

## SecretStore and ClusterSecretStore

### EKS Pod Identity Only

`AwsPodIdentityProvider` supports `service: 'SecretsManager' | 'ParameterStore'`, `region`, and
optional `role` (for `sts:AssumeRole` chaining) and `prefix`. There is intentionally no `auth`
field: ESO uses the credentials EKS injects into the controller's ServiceAccount, and static keys
or JWT `serviceAccountRef` credentials are not offered.

Both `secretStore` and `clusterSecretStore` call `assertPodIdentityProvider(config.spec)`:

- `spec`, `spec.provider`, and `spec.provider.aws` must be concrete objects written in the
  composition (not whole-object schema references), preventing an instance from injecting an `auth`
  section (`EXTERNAL_SECRETS_PROVIDER_NOT_CONCRETE`).
- Only `provider.aws` is accepted and `provider.aws.auth` is refused
  (`EXTERNAL_SECRETS_AUTH_NOT_POD_IDENTITY`).
- Only `service`, `region`, `role`, and `prefix` may come from a composition spec reference.

```typescript
import { secretStore } from 'typekro/external-secrets';

const store = secretStore({
  name: 'app-secrets',
  namespace: 'payments',
  spec: {
    provider: {
      aws: {
        service: 'SecretsManager',
        region: 'us-east-1',
        prefix: 'prod/payments/',
      },
    },
    refreshInterval: 300,
  },
  id: 'appSecretsStore',
});
```

### ClusterSecretStore Namespace Scoping

A `ClusterSecretStore` without `spec.conditions` is accessible from every namespace.
`clusterSecretStore` therefore requires `spec.conditions` and refuses unrestricted stores with
`EXTERNAL_SECRETS_CLUSTER_STORE_UNCONDITIONED`:

- Every condition must specify non-empty `namespaces` or a non-empty `namespaceSelector`
  (`matchLabels` or `matchExpressions`). An empty `namespaceSelector: {}` is refused even alongside
  other fields.
- `namespaceRegexes` are refused by default because a broad pattern such as `.*` grants access to
  every namespace. Pass `allowNamespaceRegexes: true` on `clusterSecretStore(...)` to opt in.
- Inside a `kubernetesComposition`, declare dynamic spec fields with
  `clusterSecretStoreNamespaces()` or `clusterSecretStoreConditions()` (with
  `{ allowNamespaceRegexes: true }` when opting into regexes) so the generated KRO instance schema
  enforces the same constraint at admission.

```typescript
import { type } from 'arktype';
import { kubernetesComposition } from 'typekro';
import {
  clusterSecretStore,
  clusterSecretStoreNamespaces,
} from 'typekro/external-secrets';

const sharedStore = kubernetesComposition(
  {
    name: 'shared-aws-store',
    kind: 'SharedAwsStore',
    spec: type({
      name: 'string',
      region: 'string',
      allowedNamespaces: clusterSecretStoreNamespaces(),
    }),
    status: type({ ready: 'boolean' }),
  },
  (spec) => {
    const store = clusterSecretStore({
      name: spec.name,
      spec: {
        provider: { aws: { service: 'SecretsManager', region: spec.region } },
        conditions: [{ namespaces: spec.allowedNamespaces }],
      },
      id: 'store',
    });
    return {
      ready: store.status.conditions.some(
        (c) => c.type === 'Ready' && c.status === 'True'
      ),
    };
  }
);
```

## ExternalSecret

`externalSecret` creates an `external-secrets.io/v1` `ExternalSecret` that syncs keys from a
`SecretStore` or `ClusterSecretStore` into a Kubernetes `Secret`:

```typescript
import { externalSecret } from 'typekro/external-secrets';

const appSecret = externalSecret({
  name: 'api-keys',
  namespace: 'payments',
  spec: {
    secretStoreRef: { name: 'aws-secrets-manager', kind: 'ClusterSecretStore' },
    refreshInterval: '1h',
    target: {
      name: 'api-keys',
      creationPolicy: 'Owner',
      deletionPolicy: 'Retain',
      template: {
        type: 'Opaque',
        metadata: { labels: { app: 'payments' } },
      },
    },
    data: [
      {
        secretKey: 'STRIPE_KEY',
        remoteRef: { key: 'payments/stripe', property: 'apiKey' },
      },
    ],
    dataFrom: [{ extract: { key: 'payments/shared-env' } }],
  },
  id: 'apiKeys',
});
```

## PushSecret

`pushSecret` creates an `external-secrets.io/v1alpha1` `PushSecret` that pushes keys from an
existing Kubernetes `Secret` into an external `SecretStore` or `ClusterSecretStore`:

```typescript
import { pushSecret } from 'typekro/external-secrets';

const tlsBackup = pushSecret({
  name: 'tls-backup',
  namespace: 'gateway',
  spec: {
    refreshInterval: '1h',
    updatePolicy: 'Replace',
    deletionPolicy: 'None',
    secretStoreRefs: [{ kind: 'SecretStore', name: 'aws-secrets' }],
    selector: { secret: { name: 'wildcard-tls' } },
    data: [
      {
        match: {
          secretKey: 'tls.crt',
          remoteRef: { remoteKey: 'certs/wildcard', property: 'tls.crt' },
        },
      },
    ],
  },
  id: 'tlsBackup',
});
```

## Lower-Level Helm Factories

For custom controller setups, use `externalSecretsHelmRepository` and `externalSecretsHelmRelease`
directly:

- `externalSecretsHelmRepository(config?)` defaults to `name: 'external-secrets-repo'`,
  `namespace: 'flux-system'`, `url: 'https://charts.external-secrets.io'`, `interval: '1h'`.
- `externalSecretsHelmRelease(config)` defaults to `namespace: 'flux-system'`,
  `targetNamespace: 'external-secrets'`, `version: '2.15.0'`, `interval: '10m'`, `timeout: '10m'`,
  `createNamespace: true`, 3 install/upgrade retries with rollback on upgrade failure, and drift
  detection enabled. It accepts standard `HelmReleaseLifecycleOptions` (`install`, `upgrade`,
  `driftDetection`) to override those defaults.

## Readiness

| Resource / Evaluator | Ready when |
| --- | --- |
| `SecretStore` (`secretStoreReadinessEvaluator`) | `Ready` condition is `True` (controller validated provider access) |
| `ClusterSecretStore` (`clusterSecretStoreReadinessEvaluator`) | `Ready` condition is `True` |
| `ExternalSecret` (`externalSecretReadinessEvaluator` / `externalSecretSyncedReadinessEvaluator`) | `Ready` condition is `True` and, when `metadata.generation` is set, `status.syncedResourceVersion` generation is `>= metadata.generation` |
| `externalSecretSyncAttemptedReadinessEvaluator` | `Ready` condition is `True` or `False` (first sync outcome reported; useful for optional restores where the remote secret may not exist yet) |
| `PushSecret` (`pushSecretReadinessEvaluator`) | `Ready` condition is `True` (reason `Synced`) |

## AWS Prerequisites

Create these outside TypeKro:

1. **IAM role and policy** allowing `secretsmanager:GetSecretValue`,
   `secretsmanager:DescribeSecret`, `secretsmanager:ListSecretVersionIds` (and/or SSM Parameter
   Store read permissions) for the secret ARNs the cluster should read.
2. **EKS Pod Identity association** binding that IAM role to the controller's ServiceAccount
   (`serviceAccountName`, default `external-secrets`) in the install namespace (default
   `external-secrets`).
3. **Flux CD** installed in the cluster to reconcile the `HelmRepository` and `HelmRelease`.

## Next Steps

- [Flux Integration](/api/flux/) - HelmRelease lifecycle and CRD policies
- [Karpenter](/api/karpenter/) - EKS node autoscaling
- [AWS Load Balancer Controller](/api/aws-load-balancer-controller/) - EKS ALB and NLB controller
- [Import Patterns](/api/imports) - All TypeKro subpath exports

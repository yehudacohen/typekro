---
title: External-DNS Factories
description: Factory functions for External-DNS Helm deployment and DNSEndpoint resources
---

# External-DNS Factories

::: warning Experimental
External-DNS factories are experimental. The API may change in future releases.
:::

Factory functions for deploying [External-DNS](https://kubernetes-sigs.github.io/external-dns/) via
Flux Helm resources and declaring `externaldns.k8s.io/v1alpha1` `DNSEndpoint` resources.

## Import

```typescript
import * as externalDns from 'typekro/external-dns';
// Or import specific exports:
import {
  dnsEndpoint,
  externalDnsBootstrap,
  externalDnsHelmRelease,
  externalDnsHelmRepository,
} from 'typekro/external-dns';
```

Prefer the dedicated `'typekro/external-dns'` subpath import (it is also re-exported as the
`externalDns` namespace from `'typekro'`).

## Quick Example

```typescript
import * as externalDns from 'typekro/external-dns';

const factory = externalDns.externalDnsBootstrap.factory('direct', {
  namespace: 'external-dns',
  waitForReady: true,
});

await factory.deploy({
  name: 'external-dns',
  namespace: 'external-dns',
  provider: 'aws',
  domainFilters: ['example.com'],
  policy: 'sync',
  txtOwnerId: 'typekro-example',
});
```

## Available Exports

| Export | Kind | Description |
| --- | --- | --- |
| `externalDnsBootstrap` | Composition | Creates namespace, Flux `HelmRepository`, and `HelmRelease` for External-DNS (`ExternalDnsBootstrap`) |
| `externalDnsHelmRepository` | `HelmRepository` | Flux repository defaulting to `https://kubernetes-sigs.github.io/external-dns/` in `flux-system` |
| `externalDnsHelmRelease` | `HelmRelease` | Flux `HelmRelease` for the `external-dns` chart with `HelmReleaseLifecycleOptions` |
| `dnsEndpoint` | `DNSEndpoint` | Typed `externaldns.k8s.io/v1alpha1` `DNSEndpoint` resource factory |
| `mapExternalDnsConfigToHelmValues` | Helper | Maps `ExternalDnsHelmValues` to External-DNS chart values (defaulting `policy` to `'upsert-only'`) |
| `validateExternalDnsHelmValues` | Validator | Validates chart values (`provider`, `domainFilters`, `policy`, `registry`, `replicaCount`, `logLevel`, `logFormat`, `resources`) |
| `ExternalDnsBootstrapConfigSchema`, `ExternalDnsBootstrapStatusSchema` | Schemas | ArkType spec and status schemas for `externalDnsBootstrap` |

## Bootstrap Configuration

```typescript
interface ExternalDnsBootstrapConfig {
  name: string;
  namespace?: string; // defaults to 'external-dns'
  provider: 'aws' | 'azure' | 'cloudflare' | 'google' | 'digitalocean';
  domainFilters?: string[]; // defaults to []
  policy?: 'sync' | 'upsert-only' | 'create-only'; // defaults to 'upsert-only'
  dryRun?: boolean; // defaults to false
  txtOwnerId?: string;
  interval?: string;
  logLevel?: 'panic' | 'fatal' | 'error' | 'warn' | 'info' | 'debug' | 'trace';
}
```

Use `externalDnsBootstrap.factory('direct' | 'kro', options)` to deploy the bootstrap composition.
It creates the target `Namespace`, a `HelmRepository` named `external-dns-repo` in `flux-system`,
and a `HelmRelease` in the target namespace.

- **AWS credentials**: When `provider: 'aws'`, the bootstrap auto-wires `AWS_ACCESS_KEY_ID`,
  `AWS_SECRET_ACCESS_KEY`, and optional `AWS_SESSION_TOKEN` from an `aws-route53-credentials`
  Secret (`access-key-id`, `secret-access-key`, `session-token`) and sets
  `AWS_DEFAULT_REGION: 'us-east-1'`. Other providers are passed through as Helm values, and their
  credential wiring should be configured separately (for example via `externalDnsHelmRelease`).
- **KRO mode**: When any Helm value is dynamic, the bootstrap emits a single `spec.values` CEL
  object expression so Kro does not need to schema-check arbitrary nested chart keys.

### Bootstrap Status

```typescript
interface ExternalDnsBootstrapStatus {
  phase: 'Pending' | 'Installing' | 'Ready' | 'Failed' | 'Upgrading';
  ready: boolean;
  dnsProvider: string;
  domainFilters?: string[];
  policy: string;
  dryRun: boolean;
  endpoints: {
    metrics: string;
    healthz: string;
  };
  records: {
    managed: number;
    total: number;
    errors: number;
  };
}
```

`ready` and `phase` are derived from the `HelmRelease` status conditions. `endpoints.metrics` and
`endpoints.healthz` point to port `7979` on the release's cluster Service.

## Lower-Level Helm Factories

Use `externalDnsHelmRepository` and `externalDnsHelmRelease` when you need full control over
`ExternalDnsHelmValues` (such as custom `sources`, `serviceAccount` IRSA annotations, `env`,
`resources`, `metrics`, or `rbac`) or Flux lifecycle options (`install`, `upgrade`,
`driftDetection`):

```typescript
import {
  externalDnsHelmRelease,
  externalDnsHelmRepository,
} from 'typekro/external-dns';

const repo = externalDnsHelmRepository({
  name: 'external-dns-repo',
  namespace: 'flux-system',
  interval: '5m',
  id: 'externalDnsRepo',
});

const release = externalDnsHelmRelease({
  name: 'external-dns',
  namespace: 'external-dns',
  repositoryName: repo.metadata.name,
  version: '1.15.x',
  values: {
    provider: 'cloudflare',
    domainFilters: ['example.com'],
    policy: 'upsert-only',
    sources: ['ingress', 'gateway-httproute'],
  },
  id: 'externalDnsRelease',
});
```

`externalDnsHelmRelease` defaults `namespace` to `'external-dns'`, `version` to `'*'`, and
`repositoryName` to `'external-dns-repo'`, and maps `values` through
`mapExternalDnsConfigToHelmValues` (or passes a `CelExpression<Record<string, unknown>>`
unchanged). Use `validateExternalDnsHelmValues(values)` to check mapped chart values before
deployment; it returns `{ valid: boolean; errors: string[] }`.

## DNSEndpoint Resource

Create explicit `externaldns.k8s.io/v1alpha1` `DNSEndpoint` records instead of relying on
annotations:

```typescript
import { dnsEndpoint } from 'typekro/external-dns';

const record = dnsEndpoint({
  name: 'app-dns',
  namespace: 'default',
  dnsName: 'app.example.com',
  recordType: 'A',
  targets: ['192.168.1.100'],
  recordTTL: 300,
  labels: { app: 'web' },
  providerSpecific: [{ name: 'aws/evaluate-target-health', value: 'true' }],
  id: 'appDns',
});
```

- `namespace` defaults to `'default'`, `recordType` (`'A' | 'AAAA' | 'CNAME' | 'TXT' | 'MX' | 'NS' | 'SRV'`)
  defaults to `'A'`, and `recordTTL` defaults to `300`.
- Readiness: `dnsEndpoint` is ready once `status.observedGeneration` is populated by External-DNS.

## Usage in Compositions

```typescript
import { type } from 'arktype';
import { kubernetesComposition } from 'typekro';
import * as externalDns from 'typekro/external-dns';

const app = kubernetesComposition(
  {
    name: 'dns-app',
    kind: 'DnsApp',
    spec: type({ name: 'string', hostname: 'string', loadBalancerHost: 'string' }),
    status: type({ ready: 'boolean' }),
  },
  (spec) => {
    const bootstrap = externalDns.externalDnsBootstrap({
      name: 'external-dns',
      namespace: 'external-dns',
      provider: 'aws',
      domainFilters: [spec.hostname],
    });

    externalDns.dnsEndpoint({
      name: `${spec.name}-dns`,
      namespace: 'default',
      dnsName: spec.hostname,
      recordType: 'CNAME',
      targets: [spec.loadBalancerHost],
      id: 'appDnsRecord',
    });

    return { ready: bootstrap.status.ready };
  }
);
```

## Prerequisites

External-DNS bootstrap requires Flux CD installed in your cluster. See
[Kro Runtime Bootstrap](/api/kro/compositions/runtime) for setup.

## Next Steps

- [Cert-Manager](/api/cert-manager/) - TLS certificates
- [Gateway API](/api/gateway-api/) - Vendor-neutral Gateway and route factories
- [AWS Load Balancer Controller](/api/aws-load-balancer-controller/) - EKS ALB and NLB controller
- [Kubernetes Factories](/api/kubernetes/) - Core resources

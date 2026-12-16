# Import Patterns

All TypeKro import patterns and exported subpaths in one place.

## Core APIs

```typescript
// Main composition API
import { kubernetesComposition, Cel, externalRef } from 'typekro';

// Runtime bootstrap (for Kro mode) and shared-owner boundaries
import { singleton, typeKroRuntimeBootstrap } from 'typekro';

// Types (use 'import type' for type-only imports)
import type { Enhanced, KubernetesRef, RefOrValue, CelExpression } from 'typekro';
```

## Simple Factories (Recommended)

```typescript
// Direct imports - most common pattern
import { Deployment, Service, ConfigMap, Secret } from 'typekro/simple';
import { Ingress, NetworkPolicy } from 'typekro/simple';
import { StatefulSet, Job, CronJob, DaemonSet } from 'typekro/simple';
import { Pvc, PersistentVolume, Hpa } from 'typekro/simple';
import { YamlFile, HelmChart } from 'typekro/simple';

// Alternative: namespace import
import { simple } from 'typekro';
const deploy = simple.Deployment({ id: 'app', name: 'app', image: 'nginx' });
```

## Core Factories (Full Kubernetes API)

For full control over Kubernetes resource specs, import from `typekro` or the dedicated
`typekro/kubernetes` subpath:

```typescript
import {
  deployment, service, configMap, secret,
  role, roleBinding, clusterRole, clusterRoleBinding, serviceAccount
} from 'typekro/kubernetes';

// Full Kubernetes API access
const deploy = deployment({
  id: 'app',
  metadata: { name: 'app', namespace: 'prod', labels: { app: 'my-app' } },
  spec: {
    replicas: 3,
    selector: { matchLabels: { app: 'my-app' } },
    template: {
      metadata: { labels: { app: 'my-app' } },
      spec: { containers: [{ name: 'app', image: 'nginx:latest' }] },
    },
  },
});
```

## Helm Integration

```typescript
// Dedicated Helm subpath (also re-exported from 'typekro')
import { helmRelease, helmRepository, helmReleaseConditionSummary } from 'typekro/helm';

// Simplified Helm chart (from simple factories)
import { HelmChart } from 'typekro/simple';
```

### HelmChart vs helmRelease

| | `HelmChart` | `helmRelease` |
|---|---|---|
| **Import** | `typekro/simple` | `typekro/helm` (or `typekro`) |
| **Use case** | Quick chart deployment | Full configuration control |
| **Config** | `(name, repo, chart, values?)` | `{ name, chart: {...}, values, ... }` |

```typescript
// HelmChart - simple, positional arguments
const redis = HelmChart('redis', 'https://charts.bitnami.com/bitnami', 'redis', {
  replica: { replicaCount: 3 }
});

// helmRelease - full configuration object
const redis = helmRelease({
  id: 'redis',
  name: 'redis',
  namespace: 'cache',
  interval: '10m',
  chart: {
    repository: 'https://charts.bitnami.com/bitnami',
    name: 'redis',
    version: '17.x'
  },
  values: { replica: { replicaCount: 3 } }
});
```

## Aspects

Use the dedicated subpath for cross-cutting resource customization:

```typescript
import {
  aspect,
  allResources,
  metadata,
  merge,
  withEnvVars,
  withLabels,
} from 'typekro/aspects';

const devAspects = [
  withLabels({ team: 'platform' }),
  withEnvVars({ LOG_LEVEL: 'debug' }).where({ id: 'api' }).expectOne(),
];
```

Factory tokens in aspects target resource kind/capability. Use `slot(...)` or selectors for exact semantic targeting.

## Container Build, Alchemy & Advanced Subpaths

```typescript
// Container image build utilities
import { buildContainer } from 'typekro/containers';

// Alchemy framework integration (deployers, KroResource, ClickHouse schema)
import { clickHouseSchema, clickHouseSchemaProvider, DirectTypeKroDeployer } from 'typekro/alchemy';

// Lower-level utilities, type guards, errors, and logging
import { isKubernetesRef, isCelExpression, TypeKroError } from 'typekro/advanced';

// Experimental semantic planning contracts (preview DTOs)
import type { DesiredStatePlan, ArtifactPlan } from 'typekro/experimental/planning';
```

## Ecosystem-Specific Imports

### Core & Compositions

```typescript
// Agent Substrate control plane and gVisor WorkerPools
import { agentSubstrateInstallation } from 'typekro/agent-substrate';

// Flux GitOps and pinned Flux install releases
import { gitRepository, kustomization, makeFluxInstall } from 'typekro/flux';
import { fluxV2_10_0 } from 'typekro/flux/releases/v2.10.0';

// Kro CRDs and ResourceGraphDefinitions
import { resourceGraphDefinition, kroCustomResource } from 'typekro/kro';

// Native Kubernetes full-spec factories
import { deployment, service, statefulSet, job } from 'typekro/kubernetes';

// Full-stack web app compositions
import { webAppWithProcessing, makeWebAppWithProcessing } from 'typekro/webapp';
```

### Networking, Gateways & DNS

```typescript
// APISIX gateway
import * as apisix from 'typekro/apisix';

// AWS Load Balancer Controller (EKS)
import {
  awsLoadBalancerControllerBootstrap,
  ingressClassParams,
  targetGroupBinding,
} from 'typekro/aws-load-balancer-controller';

// Caddy reverse proxy
import { caddyIngress, makeCaddyIngress, renderCaddyfile } from 'typekro/caddy';

// Cilium network policies
import { ciliumNetworkPolicy, ciliumClusterwideNetworkPolicy } from 'typekro/cilium';

// Envoy AI Gateway
import {
  makeEnvoyAIGateway,
  makeEnvoyAIGatewayPlatformInstallation,
} from 'typekro/envoy-ai-gateway';

// External-DNS
import { dnsEndpoint, externalDnsBootstrap } from 'typekro/external-dns';

// Shared vendor-neutral Kubernetes Gateway API
import {
  backendTLSPolicy,
  gateway,
  gatewayClass,
  grpcRoute,
  httpRoute,
  referenceGrant,
} from 'typekro/gateway-api';

// Traefik v3 edge proxy
import * as traefik from 'typekro/traefik';
```

### Security, Identity & Secrets

```typescript
// Cert-Manager certificates
import { certificate, clusterIssuer, issuer } from 'typekro/cert-manager';

// CrowdSec security engine
import * as crowdsec from 'typekro/crowdsec';

// External Secrets Operator (AWS Secrets Manager with EKS Pod Identity)
import {
  clusterSecretStore,
  externalSecret,
  externalSecretsAws,
  externalSecretsAwsClusterStore,
  secretStore,
} from 'typekro/external-secrets';

// Ory identity stack (Kratos, Hydra, Keto, Oathkeeper)
import * as ory from 'typekro/ory';

// Pebble ACME test server
import * as pebble from 'typekro/pebble';
```

### Databases, Caches & Storage

```typescript
// ClickHouse operator and clusters (Altinity)
import { clickhouseOperatorBootstrap, makeClickHouseCluster } from 'typekro/clickhouse';

// ClickHouse Schema via Alchemy
import { clickHouseSchema, clickHouseSchemaProvider } from 'typekro/alchemy';

// CloudNativePG PostgreSQL
import { backup, cluster, pooler } from 'typekro/cnpg';

// OpenSearch operator and clusters
import {
  makeOpenSearchCluster,
  openSearchCluster,
  openSearchOperatorBootstrap,
} from 'typekro/opensearch';

// Rook/Ceph object storage
import {
  cephObjectStore,
  rookCephOperatorBootstrap,
  rookObjectStorageClaim,
} from 'typekro/rook';

// Hyperspike Valkey cache
import { valkey } from 'typekro/valkey';
```

### Messaging & Workflows

```typescript
// Dagster OSS data orchestration
import { dagsterBootstrap, dagsterHelmRelease, dagsterHelmRepository } from 'typekro/dagster';

// Hatchet durable workflow engine
import { hatchetInstallation } from 'typekro/hatchet';

// Inngest workflow engine
import { inngestBootstrap } from 'typekro/inngest';

// NATS / JetStream and NACK CRDs
import {
  jetStreamConsumer,
  jetStreamStream,
  makeNatsBootstrap,
  natsBootstrap,
} from 'typekro/nats';

// Rivet engine control plane
import {
  createRivetControlPlaneResources,
  rivetControlPlane,
  rivetControlPlaneAdminToken,
  rivetControlPlaneS3,
} from 'typekro/rivet';
```

### Scaling & Registry

```typescript
// Harbor OCI container registry
import {
  HarborApiClient,
  harborLocalInstallation,
  harborRookS3Credentials,
} from 'typekro/harbor';

// Karpenter node autoscaling (EKS)
import { ec2NodeClass, karpenterBootstrap, nodePool } from 'typekro/karpenter';

// KEDA event-driven autoscaling
import { kedaBootstrap, scaledObject, triggerAuthentication } from 'typekro/keda';

// Kubernetes metrics-server
import {
  metricsServerBootstrap,
  metricsServerHelmRelease,
  metricsServerHelmRepository,
} from 'typekro/metrics-server';

// Vertical Pod Autoscaler
import { verticalPodAutoscaler, vpaBootstrap, vpaRecommendOnly } from 'typekro/vpa';
```

### Observability & Search

```typescript
// ClickStack (HyperDX) observability
import {
  clickstackBootstrap,
  clickstackK8sTelemetry,
  makeClickstackBootstrap,
} from 'typekro/clickstack';

// SearXNG metasearch
import { searxng, searxngBootstrap } from 'typekro/searxng';
```

## Additional Core Factories & Utilities

```typescript
// Additional Kubernetes factories
import {
  namespace, pod,
  persistentVolume, persistentVolumeClaim, storageClass,
  ingress, networkPolicy,
  statefulSet, daemonSet, job, cronJob,
} from 'typekro';

// Custom CRD creation and composition debugging
import {
  createResource,
  enableCompositionDebugging,
  getCompositionDebugLogs,
} from 'typekro';

// ArkType for schema definitions
import { type } from 'arktype';
```

## Quick Reference

### Core & Utility Subpaths

| What you need | Import from |
|---|---|
| `kubernetesComposition`, `toResourceGraph`, `Cel`, `externalRef`, `createResource`, `singleton`, `typeKroRuntimeBootstrap` | `typekro` |
| Types (`Enhanced`, `KubernetesRef`, `RefOrValue`, `CelExpression`) | `typekro` (with `import type`) |
| Simple factories (`Deployment`, `Service`, `HelmChart`, `YamlFile`, ...) | `typekro/simple` |
| Aspect helpers (`aspect`, `withLabels`, `withEnvVars`, ...) | `typekro/aspects` |
| Helm (`helmRelease`, `helmRepository`, `helmReleaseConditionSummary`) | `typekro/helm` |
| Container builds (`buildContainer`) | `typekro/containers` |
| Alchemy integration (`DirectTypeKroDeployer`, `clickHouseSchema`) | `typekro/alchemy` |
| Type guards, errors, logging (`isKubernetesRef`, `TypeKroError`) | `typekro/advanced` |
| Experimental planning contracts | `typekro/experimental/planning` |

### Ecosystem Subpaths

| Category | Ecosystem | Import from |
|---|---|---|
| Core & Compositions | [Agent Substrate](/api/agent-substrate/) | `typekro/agent-substrate` |
| Core & Compositions | [Flux](/api/flux/) | `typekro/flux`, `typekro/flux/releases/v2.10.0` |
| Core & Compositions | [Kro](/api/kro/) | `typekro/kro` |
| Core & Compositions | [Kubernetes](/api/kubernetes/) | `typekro/kubernetes` |
| Core & Compositions | [Web App Compositions](/api/webapp/) | `typekro/webapp` |
| Networking, Gateways & DNS | [APISIX](/api/apisix/) | `typekro/apisix` |
| Networking, Gateways & DNS | [AWS Load Balancer Controller](/api/aws-load-balancer-controller/) | `typekro/aws-load-balancer-controller` |
| Networking, Gateways & DNS | [Caddy](/api/caddy/) | `typekro/caddy` |
| Networking, Gateways & DNS | [Cilium](/api/cilium/) | `typekro/cilium` |
| Networking, Gateways & DNS | [Envoy AI Gateway](/api/envoy-ai-gateway/) | `typekro/envoy-ai-gateway` |
| Networking, Gateways & DNS | [External-DNS](/api/external-dns/) | `typekro/external-dns` |
| Networking, Gateways & DNS | [Gateway API](/api/gateway-api/) | `typekro/gateway-api` |
| Networking, Gateways & DNS | [Traefik](/api/traefik/) | `typekro/traefik` |
| Security, Identity & Secrets | [Cert-Manager](/api/cert-manager/) | `typekro/cert-manager` |
| Security, Identity & Secrets | [CrowdSec](/api/crowdsec/) | `typekro/crowdsec` |
| Security, Identity & Secrets | [External Secrets](/api/external-secrets/) | `typekro/external-secrets` |
| Security, Identity & Secrets | [Ory](/api/ory/) | `typekro/ory` |
| Security, Identity & Secrets | [Pebble](/api/pebble/) | `typekro/pebble` |
| Databases, Caches & Storage | [ClickHouse](/api/clickhouse/) | `typekro/clickhouse` |
| Databases, Caches & Storage | [ClickHouse Schema (Alchemy)](/api/alchemy/clickhouse-schema) | `typekro/alchemy` |
| Databases, Caches & Storage | [CloudNativePG](/api/cnpg/) | `typekro/cnpg` |
| Databases, Caches & Storage | [OpenSearch](/api/opensearch/) | `typekro/opensearch` |
| Databases, Caches & Storage | [Rook/Ceph Object Storage](/api/rook/) | `typekro/rook` |
| Databases, Caches & Storage | [Valkey](/api/valkey/) | `typekro/valkey` |
| Messaging & Workflows | [Dagster OSS](/api/dagster/) | `typekro/dagster` |
| Messaging & Workflows | [Hatchet](/api/hatchet/) | `typekro/hatchet` |
| Messaging & Workflows | [Inngest](/api/inngest/) | `typekro/inngest` |
| Messaging & Workflows | [NATS / JetStream](/api/nats/) | `typekro/nats` |
| Messaging & Workflows | [Rivet](/api/rivet/) | `typekro/rivet` |
| Scaling & Registry | [Harbor](/api/harbor/) | `typekro/harbor` |
| Scaling & Registry | [Karpenter](/api/karpenter/) | `typekro/karpenter` |
| Scaling & Registry | [KEDA](/api/keda/) | `typekro/keda` |
| Scaling & Registry | [Metrics Server](/api/metrics-server/) | `typekro/metrics-server` |
| Scaling & Registry | [Vertical Pod Autoscaler](/api/vpa/) | `typekro/vpa` |
| Observability & Search | [ClickStack (HyperDX)](/api/clickstack/) | `typekro/clickstack` |
| Observability & Search | [SearXNG](/api/searxng/) | `typekro/searxng` |

## Enhanced Resource Methods

All factory functions return `Enhanced` resources with these methods:

```typescript
const database = Deployment({ id: 'database', name: 'database', image: 'postgres:16' });
const deploy = Deployment({ id: 'app', name: 'app', image: 'nginx' });

// Custom readiness evaluation
deploy.withReadinessEvaluator((resource) => ({
  ready: resource.status?.readyReplicas === resource.spec?.replicas,
  message: `${resource.status?.readyReplicas}/${resource.spec?.replicas} ready`
}));

// Explicit dependencies (when auto-detection isn't enough)
deploy.dependsOn(database);
```

See [Custom Integrations](/advanced/custom-integrations) for details on these methods.

## Next Steps

- [API Reference Overview](/api/) - All TypeKro APIs and ecosystems
- [Aspects](/api/aspects) - Cross-cutting resource customization
- [Factory Functions](/api/factories/) - Factory import paths and usage
- [Core Types](/api/types) - Type-only imports and resource types

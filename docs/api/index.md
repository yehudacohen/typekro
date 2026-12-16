# API Reference

Complete reference for TypeKro APIs, functions, ecosystems, and types.

## Core Composition APIs

### [kubernetesComposition](./kubernetes-composition.md)

The imperative API — single function creates resources and returns status with automatic JavaScript-to-CEL conversion.

```typescript
import { type } from 'arktype';
import { kubernetesComposition } from 'typekro';
import { Deployment } from 'typekro/simple';

const webApp = kubernetesComposition(
  {
    name: 'webapp',
    apiVersion: 'example.com/v1alpha1',
    kind: 'WebApp',
    spec: type({ name: 'string', image: 'string' }),
    status: type({ ready: 'boolean' })
  },
  (spec) => {
    const deploy = Deployment({ id: 'deploy', name: spec.name, image: spec.image });
    return { ready: deploy.status.readyReplicas > 0 };
  }
);
```

### [toResourceGraph](./kubernetes-composition.md#toresourcegraph-api)

The declarative API — separate resource builder and status builder with explicit CEL expressions.

```typescript
import { type } from 'arktype';
import { toResourceGraph, Cel, createDeployment } from 'typekro';

const webApp = toResourceGraph(
  { name: 'webapp', apiVersion: 'example.com/v1alpha1', kind: 'WebApp',
    spec: type({ name: 'string' }), status: type({ ready: 'boolean' }) },
  (schema) => ({
    deploy: createDeployment({ name: schema.spec.name, image: 'nginx' }),
  }),
  (schema, resources) => ({
    ready: Cel.expr<boolean>(resources.deploy.status.readyReplicas, ' > 0'),
  })
);
```

See the [Choosing Your API](./kubernetes-composition.md#choosing-your-api) section for a comparison and decision tree.

## Expression & Customization APIs

### [CEL Expressions](./cel.md)

Explicit CEL expressions for advanced patterns.

```typescript
import { Cel } from 'typekro';

// Most cases: use natural JavaScript (auto-converted to CEL)
ready: deployment.status.readyReplicas > 0

// Advanced: explicit CEL for complex list operations
Cel.expr('size(pods.filter(p, p.status.phase == "Running"))')
```

### [YAML & Helm Closures](./yaml-closures.md)

Deploy external YAML files and Helm charts.

```typescript
import { helmRelease } from 'typekro';
import { YamlFile, HelmChart } from 'typekro/simple';

// Simple YAML file
YamlFile('./manifests/crds.yaml')

// Simple Helm chart
HelmChart('nginx', 'https://charts.bitnami.com/bitnami', 'nginx')

// Full HelmRelease configuration
helmRelease({
  id: 'nginx',
  name: 'nginx',
  chart: { repository: 'https://charts.bitnami.com/bitnami', name: 'nginx' }
})
```

### [Aspects](./aspects.md)

Typed resource customization at render and factory time.

```typescript
import { withEnvVars, withLabels } from 'typekro/aspects';

const aspects = [
  withLabels({ team: 'platform' }),
  withEnvVars({ LOG_LEVEL: 'debug' }).where({ id: 'api' }).expectOne(),
];

app.factory('direct', { namespace: 'dev', aspects });
```

### [Container Build](./containers/)

Build and push OCI container images alongside Kubernetes compositions (`typekro/containers`).

## Type System & Factory Functions

### [Core Types](./types.md)

Essential TypeScript types: `Enhanced`, `RefOrValue`, `KubernetesRef`, `CelExpression`.

### [Factory Functions](/api/factories/)

Overview of simple and full-spec Kubernetes factory functions (Workloads, Networking, Config, Storage, RBAC, YAML).

## Ecosystems

### Core & Compositions

| Ecosystem | Import | Description |
| --- | --- | --- |
| [Agent Substrate](./agent-substrate/) | `typekro/agent-substrate` | Pinned Agent Substrate v1.0.0 control plane and gVisor WorkerPools |
| [Flux](./flux/) | `typekro/flux` | GitOps: `gitRepository`, `kustomization`, Flux install releases, and HelmRelease policies |
| [Kro](./kro/) | `typekro/kro` | `ResourceGraphDefinition`, `kroCustomResource`, and [Kro Runtime Bootstrap](./kro/compositions/runtime.md) |
| [Kubernetes](./kubernetes/) | `typekro/kubernetes` / `typekro/simple` | Native Kubernetes resources: Deployment, Service, ConfigMap, Secret, RBAC, Storage |
| [Web App Compositions](./webapp/) | `typekro/webapp` | Full-stack web application compositions wiring PostgreSQL, Valkey, and Inngest |

### Networking, Gateways & DNS

| Ecosystem | Import | Description |
| --- | --- | --- |
| [APISIX](./apisix/) | `typekro/apisix` | Apache APISIX gateway bootstrap via Flux Helm |
| [AWS Load Balancer Controller](./aws-load-balancer-controller/) | `typekro/aws-load-balancer-controller` | EKS ALB/NLB controller bootstrap, `TargetGroupBinding`, and `IngressClassParams` |
| [Caddy](./caddy/) | `typekro/caddy` | Config-driven Caddy reverse proxy with built-in `tls internal` CA support |
| [Cilium](./cilium/) | `typekro/cilium` | Cilium network policies (`CiliumNetworkPolicy`, `CiliumClusterwideNetworkPolicy`) and bootstrap |
| [Envoy AI Gateway](./envoy-ai-gateway/) | `typekro/envoy-ai-gateway` | Envoy Gateway and Envoy AI Gateway platform installation and logical model routing |
| [External-DNS](./external-dns/) | `typekro/external-dns` | External-DNS Helm bootstrap and `DNSEndpoint` resource factories |
| [Gateway API](./gateway-api/) | `typekro/gateway-api` | Vendor-neutral `GatewayClass`, `Gateway`, `HTTPRoute`, `GRPCRoute`, `ReferenceGrant`, and `BackendTLSPolicy` |
| [Traefik](./traefik/) | `typekro/traefik` | Traefik v3 edge proxy bootstrap, middleware CRDs, and Gateway API integration |

### Security, Identity & Secrets

| Ecosystem | Import | Description |
| --- | --- | --- |
| [Cert-Manager](./cert-manager/) | `typekro/cert-manager` | Automated TLS certificate management (`Certificate`, `Issuer`, `ClusterIssuer`, and bootstrap) |
| [CrowdSec](./crowdsec/) | `typekro/crowdsec` | CrowdSec security engine bootstrap, bouncers, and AppSec WAF integration |
| [External Secrets](./external-secrets/) | `typekro/external-secrets` | External Secrets Operator controller, `SecretStore`, `ClusterSecretStore`, and `ExternalSecret` (AWS Pod Identity) |
| [Ory](./ory/) | `typekro/ory` | Ory identity stack (Kratos, Hydra, Keto, Oathkeeper) via Flux Helm |
| [Pebble](./pebble/) | `typekro/pebble` | Pebble ACME test server for local and CI certificate testing |

### Databases, Caches & Storage

| Ecosystem | Import | Description |
| --- | --- | --- |
| [ClickHouse](./clickhouse/) | `typekro/clickhouse` | Altinity ClickHouse operator and cluster compositions (plus [ClickHouse Schema (Alchemy)](./alchemy/clickhouse-schema.md)) |
| [CloudNativePG](./cnpg/) | `typekro/cnpg` | CloudNativePG PostgreSQL operator, `Cluster`, `Pooler`, and `Backup` factories |
| [OpenSearch](./opensearch/) | `typekro/opensearch` | OpenSearch operator bootstrap and cluster compositions |
| [Rook/Ceph Object Storage](./rook/) | `typekro/rook` | Rook-Ceph operator, `CephObjectStore`, storage classes, and object bucket claims |
| [Valkey](./valkey/) | `typekro/valkey` | Hyperspike Valkey operator and cluster factories |

### Messaging & Workflows

| Ecosystem | Import | Description |
| --- | --- | --- |
| [Dagster OSS](./dagster/) | `typekro/dagster` | Dagster data orchestration platform bootstrap via Flux Helm |
| [Hatchet](./hatchet/) | `typekro/hatchet` | Hatchet durable-workflow platform installation with externalized database and secrets |
| [Inngest](./inngest/) | `typekro/inngest` | Inngest event-driven workflow engine bootstrap |
| [NATS / JetStream](./nats/) | `typekro/nats` | NATS and JetStream bootstrap, NACK `Stream`/`Consumer` CRDs, and operator JWT accounts |
| [Rivet](./rivet/) | `typekro/rivet` | Self-hosted Rivet engine control-plane factories and KRO `ResourceGraphDefinition` graphs |

### Scaling & Registry

| Ecosystem | Import | Description |
| --- | --- | --- |
| [Harbor](./harbor/) | `typekro/harbor` | Harbor OCI container registry installation, S3 credential projection, and project reconciliation |
| [Karpenter](./karpenter/) | `typekro/karpenter` | EKS Karpenter controller bootstrap, spot pools, `NodePool`, and `EC2NodeClass` |
| [KEDA](./keda/) | `typekro/keda` | KEDA event-driven autoscaling (`ScaledObject`, `TriggerAuthentication`, and bootstrap) |
| [Metrics Server](./metrics-server/) | `typekro/metrics-server` | Kubernetes `metrics-server` bootstrap via Flux with typed placement and InternalIP defaults |
| [Vertical Pod Autoscaler](./vpa/) | `typekro/vpa` | Kubernetes VPA controller bootstrap, `VerticalPodAutoscaler`, and recommend-only helpers |

### Observability & Search

| Ecosystem | Import | Description |
| --- | --- | --- |
| [ClickStack (HyperDX)](./clickstack/) | `typekro/clickstack` | ClickStack / HyperDX observability stack and Kubernetes OpenTelemetry collection |
| [SearXNG](./searxng/) | `typekro/searxng` | SearXNG metasearch engine composition and bootstrap |

## Quick Reference

### Import Patterns

See [Import Patterns](./imports.md) for complete import documentation across all exported subpaths.

```typescript
// Core APIs
import { kubernetesComposition, Cel, externalRef } from 'typekro';

// Simple factories (recommended)
import { Deployment, Service, ConfigMap } from 'typekro/simple';

// Helm integration
import { helmRelease, helmRepository } from 'typekro/helm';

// Cross-cutting resource customization
import { withLabels, withEnvVars } from 'typekro/aspects';

// Types
import type { Enhanced, KubernetesRef } from 'typekro';
```

### Common Patterns

```typescript
import { Deployment, Service } from 'typekro/simple';

// Cross-resource references
const db = Deployment({ id: 'db', name: 'db', image: 'postgres' });
const dbService = Service({
  id: 'dbSvc',
  name: 'db-svc',
  selector: { app: 'db' },
  ports: [{ port: 5432 }]
});
const app = Deployment({
  id: 'app',
  name: 'app',
  image: 'myapp',
  env: { DB_HOST: dbService.status.clusterIP }
});

// Status expressions (JavaScript auto-converted to CEL)
return {
  ready: app.status.readyReplicas >= spec.replicas,
  url: `https://${spec.hostname}`
};
```

## Next Steps

- [Getting Started](/guide/getting-started) - 5-minute quick start
- [Import Patterns](./imports.md) - Every TypeKro import path in one place
- [kubernetesComposition](./kubernetes-composition.md) - Primary composition API
- [Aspects](./aspects.md) - Cross-cutting resource customization
- [Factory Functions](./factories/) - All Kubernetes factory functions

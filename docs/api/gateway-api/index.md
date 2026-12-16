---
title: Gateway API
description: Vendor-neutral Kubernetes Gateway API factories and condition-based readiness evaluators
---

# Gateway API

`typekro/gateway-api` provides shared, vendor-neutral factories, ArkType schemas, and
condition-based readiness evaluators for the upstream Kubernetes
[Gateway API](https://gateway-api.sigs.k8s.io/) resources (`gateway.networking.k8s.io`):

- `gatewayClass` (`v1`, cluster-scoped)
- `gateway` (`v1`, namespaced)
- `httpRoute` (`v1`, namespaced)
- `grpcRoute` (`v1`, namespaced)
- `referenceGrant` (`v1beta1`, namespaced)
- `backendTLSPolicy` (`v1alpha3`, namespaced)

Every Gateway API controller in TypeKro (such as [Envoy AI Gateway](/api/envoy-ai-gateway/) and
[Traefik](/api/traefik/)) builds on this shared module and differs only by
`GatewayClass.spec.controllerName`. Vendor-specific policy CRDs remain in their respective
ecosystem packages.

Schemas were verified field-by-field against Gateway API **v1.2.1** experimental channel CRDs.

## Import

```typescript
import {
  backendTLSPolicy,
  gateway,
  gatewayClass,
  grpcRoute,
  httpRoute,
  referenceGrant,
} from 'typekro/gateway-api';
```

Prefer the dedicated `'typekro/gateway-api'` subpath import (it is also re-exported as the
`gatewayApi` namespace from `'typekro'`).

## Quick Example

```typescript
import { gateway, gatewayClass, httpRoute } from 'typekro/gateway-api';

const gwClass = gatewayClass({
  name: 'eg',
  spec: {
    controllerName: 'gateway.envoyproxy.io/gatewayclass-controller',
  },
  id: 'gwClass',
});

const gw = gateway({
  name: 'public',
  namespace: 'gateway-system',
  spec: {
    gatewayClassName: gwClass.metadata.name,
    listeners: [
      {
        name: 'http',
        protocol: 'HTTP',
        port: 80,
        allowedRoutes: { namespaces: { from: 'Same' } },
      },
    ],
  },
  id: 'publicGateway',
});

const route = httpRoute({
  name: 'web',
  namespace: 'gateway-system',
  spec: {
    parentRefs: [{ name: gw.metadata.name, sectionName: 'http' }],
    hostnames: ['app.example.com'],
    rules: [
      {
        matches: [{ path: { type: 'PathPrefix', value: '/' } }],
        backendRefs: [{ name: 'web-svc', port: 8080 }],
      },
    ],
  },
  id: 'webRoute',
});
```

## Available Exports

### Resource Factories

| Export | Kind | API Version | Scope |
| --- | --- | --- | --- |
| `gatewayClass` | `GatewayClass` | `gateway.networking.k8s.io/v1` | Cluster |
| `gateway` | `Gateway` | `gateway.networking.k8s.io/v1` | Namespaced |
| `httpRoute` | `HTTPRoute` | `gateway.networking.k8s.io/v1` | Namespaced |
| `grpcRoute` | `GRPCRoute` | `gateway.networking.k8s.io/v1` | Namespaced |
| `referenceGrant` | `ReferenceGrant` | `gateway.networking.k8s.io/v1beta1` | Namespaced |
| `backendTLSPolicy` | `BackendTLSPolicy` | `gateway.networking.k8s.io/v1alpha3` | Namespaced |

### Constants

| Constant | Value |
| --- | --- |
| `GATEWAY_API_GROUP` | `'gateway.networking.k8s.io'` |
| `GATEWAY_API_VERSION` | `'gateway.networking.k8s.io/v1'` |
| `GATEWAY_API_REFERENCE_GRANT_VERSION` | `'gateway.networking.k8s.io/v1beta1'` |
| `GATEWAY_API_TLS_POLICY_VERSION` | `'gateway.networking.k8s.io/v1alpha3'` |
| `GATEWAY_API_ACCEPTED_CONDITION` | `'Accepted'` |
| `GATEWAY_API_PROGRAMMED_CONDITION` | `'Programmed'` |
| `GATEWAY_API_RESOLVED_REFS_CONDITION` | `'ResolvedRefs'` |

### Readiness Evaluators and Helpers

| Export | Description |
| --- | --- |
| `gatewayApiGatewayClassReadinessEvaluator` | Ready when `Accepted=True` for current generation |
| `gatewayApiGatewayReadinessEvaluator` | Ready when both `Accepted=True` and `Programmed=True` for current generation |
| `gatewayApiRouteReadinessEvaluator` | Ready when at least one parent reports `Accepted=True` and none reports `ResolvedRefs=False` |
| `gatewayApiAcceptedReadinessEvaluator` | Generic evaluator requiring top-level `Accepted=True` and no `NotAccepted=True` |
| `createGatewayApiPolicyReadinessEvaluator(controllerName)` | Builds a portable policy evaluator scoped to one controller's ancestor conditions |
| `gatewayApiConditionReadiness(liveResource, acceptedType, rejectedTypes)` | Generic condition-checking helper |
| `gatewayApiConditionIsCurrent(condition, generation)` | Checks `observedGeneration` freshness (accepts omitted `observedGeneration` for sparse controllers) |

### Schemas and Types

Every spec and identity type is inferred from an exported ArkType schema (`*Schema`), while
observed controller status shapes are exported as TypeScript interfaces:

- **Spec schemas & types:** `GatewayClassSpecSchema` / `GatewayClassSpec`, `GatewaySpecSchema` /
  `GatewaySpec`, `GatewayListenerSchema` / `GatewayListener`, `GatewayTLSConfigSchema` /
  `GatewayTLSConfig`, `AllowedRoutesSchema` / `AllowedRoutes`, `HTTPRouteSpecSchema` /
  `HTTPRouteSpec`, `HTTPRouteRuleSchema` / `HTTPRouteRule`, `HTTPRouteMatchSchema` /
  `HTTPRouteMatch`, `HTTPRouteFilterSchema` / `HTTPRouteFilter`, `HTTPHeaderFilterSchema` /
  `HTTPHeaderFilter`, `GRPCRouteSpecSchema` / `GRPCRouteSpec`, `GRPCRouteRuleSchema` /
  `GRPCRouteRule`, `GRPCRouteMatchSchema` / `GRPCRouteMatch`, `ParentReferenceSchema` /
  `ParentReference`, `BackendRefSchema` / `BackendRef`, `ReferenceGrantSpecSchema` /
  `ReferenceGrantSpec`, `BackendTLSPolicySpecSchema` / `BackendTLSPolicySpec`,
  `SecretObjectReferenceSchema` / `SecretObjectReference`.
- **Config & metadata types:** `GatewayApiClusterResourceMetadataSchema` /
  `GatewayApiClusterResourceMetadata`, `GatewayApiNamespacedResourceMetadataSchema` /
  `GatewayApiNamespacedResourceMetadata`, `GatewayApiClusterResourceConfig<TSpec>`,
  `GatewayApiNamespacedResourceConfig<TSpec>`, `BackendTLSPolicyConfigSchema` /
  `BackendTLSPolicyConfig`.
- **Status interfaces:** `KubernetesCondition`, `AcceptedResourceStatus`, `GatewayObservedStatus`,
  `RouteObservedStatus`, `GatewayPolicyObservedStatus`.

## Resource Configuration

Every cluster-scoped factory accepts `name`, optional `labels`, `annotations`, `id`, and `spec`.
Every namespaced factory additionally requires `namespace`. Set `id` whenever `name` is a
composition schema reference.

### GatewayClass

`gatewayClass<TController>` optionally pins `spec.controllerName` to a literal type and accepts
optional `description` and `parametersRef`:

```typescript
import { gatewayClass } from 'typekro/gateway-api';

const cls = gatewayClass({
  name: 'traefik',
  spec: {
    controllerName: 'traefik.io/gateway-controller',
    description: 'Traefik Gateway API controller',
  },
  id: 'traefikClass',
});
```

### Gateway

Listeners accept `protocol` values `'HTTP' | 'HTTPS' | 'TLS' | 'TCP' | 'UDP'`, ports `1..65535`,
optional `hostname`, `tls` (`mode: 'Terminate' | 'Passthrough'`, `certificateRefs`,
`frontendValidation`, `options`), and `allowedRoutes` (`namespaces.from: 'All' | 'Selector' | 'Same'`
and `kinds`). `Gateway.spec` also supports `addresses`, `infrastructure` (`labels`, `annotations`,
`parametersRef`), and `backendTLS.clientCertificateRef`.

```typescript
import { gateway } from 'typekro/gateway-api';

const edge = gateway({
  name: 'edge',
  namespace: 'gateway-system',
  spec: {
    gatewayClassName: 'traefik',
    listeners: [
      {
        name: 'https',
        protocol: 'HTTPS',
        port: 443,
        hostname: '*.example.com',
        tls: {
          mode: 'Terminate',
          certificateRefs: [{ name: 'wildcard-example-tls' }],
        },
        allowedRoutes: {
          namespaces: {
            from: 'Selector',
            selector: { matchLabels: { 'gateway-access': 'enabled' } },
          },
        },
      },
    ],
  },
  id: 'edgeGateway',
});
```

### HTTPRoute

`HTTPRoute` requires `parentRefs` and supports `hostnames` and `rules` with:

- `matches`: `path` (`Exact` | `PathPrefix` | `RegularExpression`), `headers`, `queryParams`,
  `method`
- `filters`: `RequestHeaderModifier`, `ResponseHeaderModifier`, `RequestRedirect`, `URLRewrite`,
  `RequestMirror`, `ExtensionRef` (for vendor middleware)
- `backendRefs`: `name`, `namespace?`, `group?`, `kind?`, `port?`, `weight?` (`0..1000000`), and
  per-backend `filters`
- `timeouts` (`request`, `backendRequest`), `retry` (`codes` `400..599`, `attempts`, `backoff`),
  and `sessionPersistence` (`Cookie` | `Header`)

```typescript
import { httpRoute } from 'typekro/gateway-api';

const apiRoute = httpRoute({
  name: 'api',
  namespace: 'apps',
  spec: {
    parentRefs: [{ name: 'edge', namespace: 'gateway-system', sectionName: 'https' }],
    hostnames: ['api.example.com'],
    rules: [
      {
        matches: [{ path: { type: 'PathPrefix', value: '/v1' } }],
        filters: [
          {
            type: 'URLRewrite',
            urlRewrite: {
              path: { type: 'ReplacePrefixMatch', replacePrefixMatch: '/' },
            },
          },
        ],
        backendRefs: [{ name: 'api-service', port: 8080, weight: 100 }],
        timeouts: { request: '30s', backendRequest: '10s' },
      },
    ],
  },
  id: 'apiRoute',
});
```

### GRPCRoute

`GRPCRoute` matches by `method` (`service`, `method`, `type: 'Exact' | 'RegularExpression'`) and
`headers`, and supports `filters`, `backendRefs`, and `sessionPersistence`:

```typescript
import { grpcRoute } from 'typekro/gateway-api';

const grpc = grpcRoute({
  name: 'orders-grpc',
  namespace: 'apps',
  spec: {
    parentRefs: [{ name: 'edge', namespace: 'gateway-system' }],
    hostnames: ['grpc.example.com'],
    rules: [
      {
        matches: [{ method: { service: 'orders.v1.OrderService', method: 'GetOrder' } }],
        backendRefs: [{ name: 'orders-svc', port: 9090 }],
      },
    ],
  },
  id: 'ordersGrpcRoute',
});
```

### ReferenceGrant

Grants resources in `from` namespaces permission to reference `to` resources in the
`ReferenceGrant`'s own namespace (for example, allowing a `Gateway` in `gateway-system` to
reference a TLS `Secret` in `certs`, or an `HTTPRoute` to target a `Service` in another namespace):

```typescript
import { referenceGrant } from 'typekro/gateway-api';

const allowCertRef = referenceGrant({
  name: 'allow-gateway-tls',
  namespace: 'certs',
  spec: {
    from: [
      {
        group: 'gateway.networking.k8s.io',
        kind: 'Gateway',
        namespace: 'gateway-system',
      },
    ],
    to: [{ group: '', kind: 'Secret', name: 'wildcard-example-tls' }],
  },
  id: 'allowCertRef',
});
```

### BackendTLSPolicy

Configures TLS verification when a Gateway connects to a backend. Because a cluster can run
multiple Gateway API controllers, `backendTLSPolicy` requires `controllerName` so its readiness
evaluator checks only the `status.ancestors` entries published by that controller:

```typescript
import { backendTLSPolicy } from 'typekro/gateway-api';

const tlsPolicy = backendTLSPolicy({
  name: 'backend-tls',
  namespace: 'apps',
  controllerName: 'gateway.envoyproxy.io/gatewayclass-controller',
  spec: {
    targetRefs: [{ group: '', kind: 'Service', name: 'payments-api' }],
    validation: {
      hostname: 'payments.internal.example.com',
      caCertificateRefs: [{ group: '', kind: 'ConfigMap', name: 'internal-ca' }],
    },
  },
  id: 'backendTls',
});
```

## Readiness Semantics

All condition-based evaluators verify `observedGeneration === metadata.generation` whenever the
controller supplies `observedGeneration`.

| Resource | Ready condition | Failure / non-ready behavior |
| --- | --- | --- |
| `GatewayClass` | `Accepted=True` | Waiting until accepted |
| `Gateway` | `Accepted=True` **and** `Programmed=True` | Not ready if either is `False` or pending |
| `HTTPRoute` / `GRPCRoute` | At least one parent `Accepted=True` and no parent `ResolvedRefs=False` | Not ready if `parents` is empty or any parent reports `Accepted=False` or `ResolvedRefs=False` |
| `ReferenceGrant` | Always ready | Pure authorization resource with no `status` subresource |
| `BackendTLSPolicy` | Ancestor matching `controllerName` reports `Accepted=True` | `Accepted=False` or `ResolvedRefs=False` returns `terminal: true` |

## Prerequisites

Install the Kubernetes Gateway API CRDs and a Gateway API controller (for example,
[Traefik](/api/traefik/) or [Envoy AI Gateway](/api/envoy-ai-gateway/)) in your cluster before
deploying Gateway API resources.

## Next Steps

- [Traefik](/api/traefik/) - Traefik v3 Gateway API controller and middleware factories
- [Envoy AI Gateway](/api/envoy-ai-gateway/) - Envoy Gateway and AI Gateway factories
- [Cert-Manager](/api/cert-manager/) - TLS certificates for Gateway listeners
- [External-DNS](/api/external-dns/) - Automated DNS records for Gateways and routes

---
title: Agent Substrate
description: Install the pinned Agent Substrate v1.0.0 Kubernetes control plane and gVisor WorkerPools through TypeKro
---

# Agent Substrate

`typekro/agent-substrate` installs the Kubernetes control plane of
[Agent Substrate](https://github.com/agent-substrate/substrate) **v1.0.0** as ordinary TypeKro
declarations, in dependency order, with unified CEL readiness for every rollout and reverse-order
uninstallation.

## Import

```typescript
import { agentSubstrateInstallation } from 'typekro/agent-substrate';
```

`typekro/agent-substrate` is a subpath export only; it is not re-exported from `typekro`.

## Quick Example

```typescript
import { agentSubstrateInstallation } from 'typekro/agent-substrate';

const substrate = agentSubstrateInstallation({
  ingressAllowedSpiffeIds: ['spiffe://cluster.local/ns/app/sa/client'],
  workerPools: [
    {
      namespace: 'agents',
      name: 'default',
      replicas: 2,
    },
  ],
});

const factory = substrate.factory('direct', { waitForReady: true });
await factory.deploy({});
```

## Available Exports

| Export | Kind | Description |
| --- | --- | --- |
| `agentSubstrateInstallation(options?)` | Function | Returns a `CallableComposition<object, { ready: boolean }>` (`AgentSubstrateInstallation`, name `agent-substrate-installation-v1`) |
| `agentSubstrateVersion` | Constant | Pinned release tag (`'v1.0.0'`) |
| `agentSubstrateCommit` | Constant | Upstream commit the release tag names (`'b34fbee742906494b5eb4f1f36987176bf8770a4'`) |
| `agentSubstrateBundleSha256` | Constant | Canonical SHA-256 of the reviewed v1.0.0 release bundle |
| `agentSubstrateNamespace` | Constant | Fixed control-plane namespace (`'ate-system'`) |
| `agentSubstrateNamespaceOwnerAnnotation` | Constant | Ownership annotation stamped on every Namespace the installation creates |
| `AgentSubstrateInstallationOptions` | Type | Options accepted by `agentSubstrateInstallation` |
| `AgentSubstrateWorkerPool` | Type | Configuration for a gVisor `WorkerPool` |

## Options

Only two options customize the installation:

```typescript
interface AgentSubstrateInstallationOptions {
  readonly ingressAllowedSpiffeIds?: readonly string[];
  readonly workerPools?: readonly AgentSubstrateWorkerPool[];
}

interface AgentSubstrateWorkerPool {
  readonly namespace: string;
  readonly name: string;
  readonly replicas: number;
  readonly sandboxConfig?: string;
  readonly nodeSelector?: Readonly<Record<string, string>>;
  readonly tolerations?: readonly V1Toleration[];
  readonly resources?: V1ResourceRequirements;
}
```

- **`ingressAllowedSpiffeIds`**: Exact-match SPIFFE IDs passed to `atenet-router` as
  `--ingress-allowed-spiffe-ids`. This is the only value substituted into the pinned release's own
  objects. When unset, no client can reach actors through the router.
- **`workerPools`**: Declares `ate.dev/v1` gVisor `WorkerPool` resources running the release's
  digest-pinned `ateworker-gvisor` image, each in a namespace owned by the installation. Omit
  `sandboxConfig` to resolve the class default (`gvisor-default`).

### Validation

`agentSubstrateInstallation` validates options immediately and throws `TypeKroError` with code
`AGENT_SUBSTRATE_INVALID_OPTIONS` when:

- Any entry in `ingressAllowedSpiffeIds` is not a valid SPIFFE ID or is duplicated.
- Any WorkerPool `namespace` or `name` is not a valid DNS-1123 label (at most 63 characters).
- A WorkerPool targets a bundle namespace (`ate-system`, `podcertificate-controller-system`),
  `default`, or any `kube-*` namespace.
- `replicas` is negative or not a whole integer (zero replicas is allowed).
- `sandboxConfig` is not a valid DNS subdomain.
- Two WorkerPools share the same `namespace/name`.

## Pinned Release Bundle

The caller does not supply manifests. TypeKro vendors the canonical render of `v1.0.0` (commit
`b34fbee742906494b5eb4f1f36987176bf8770a4`) across 16 upstream files under `manifests/ate-install/`:

- **Integrity check**: Before building the composition, TypeKro hashes the canonical bundle JSON
  and verifies it matches `agentSubstrateBundleSha256` and that every container and init container
  runs a digest-pinned `ghcr.io/agent-substrate/substrate/<image>:v1.0.0@sha256:...` release image.
- **Included**: Canonical published-image install with no preview gates, Envoy dataplane, default
  footprint, gVisor `SandboxConfig` (`gvisor-default`), and egress credential injection off.
- **Excluded (owned separately)**: Bundled PostgreSQL, microVM `SandboxConfig` (requires staged
  guest assets), the Kubernetes Secrets credential provider, and GKE Managed Prometheus monitoring.
- **Fixed namespaces**: The control plane always installs into `ate-system` and
  `podcertificate-controller-system`; upstream flags, Service DNS names, NetworkPolicies, and
  certificate identities reference those names literally, so the installation is not relocatable.

## Apply Order

Resources are wired into seven dependency phases matching `ate-setup deploy ate-system`:

1. Namespaces (`ate-system`, `podcertificate-controller-system`, and WorkerPool namespaces)
2. CustomResourceDefinitions
3. RBAC, ConfigMaps, Services, NetworkPolicies, and the SandboxConfig admission policy
4. `SandboxConfig` (`gvisor-default`)
5. `podcertificate-controller` Deployment
6. Control-plane Deployments and DaemonSets
7. `WorkerPool` resources

## Namespace Ownership and Uninstall

Every `Namespace` created by the installation carries the ownership annotation
`typekro.io/agent-substrate-installation=agent-substrate-installation-v1`
(`agentSubstrateNamespaceOwnerAnnotation`). Applying over an existing namespace without that
annotation fails with `ResourceOwnershipError` before patching anything, preventing unrelated
namespaces from being adopted or deleted on uninstall.

Cluster-scoped resources (including Namespaces, CRDs, and cluster RBAC) carry the
`agent-substrate-cluster` deletion scope. After draining and finalizing actors, remove them with:

```typescript
await factory.deleteInstance('agent-substrate-installation-v1', {
  scopes: ['agent-substrate-cluster'],
});
```

## Readiness

Each resource evaluator and the root `status.ready` expression share the same CEL predicates so
resource-level and composition-level readiness cannot disagree. Any resource with a
`deletionTimestamp` is treated as not ready.

| Kind | Ready when |
| --- | --- |
| `CustomResourceDefinition` | `Established=True` and `NamesAccepted=True` |
| `Deployment` | Current generation observed; `replicas`, `updatedReplicas`, `readyReplicas`, and `availableReplicas` all match desired replicas |
| `DaemonSet` | Current generation observed; `updatedNumberScheduled`, `numberReady`, and `numberAvailable` all match `desiredNumberScheduled` |
| `SandboxConfig` | Not deleting |
| `WorkerPool` | `replicas` and `readyReplicas` match `spec.replicas`, and every sandbox class is `Resolved=True` for the current generation with no `pendingConfigRef` |
| Other objects | Accepted by the API server |

## Prerequisites

Create these runtime-state Secrets and ConfigMaps before the control plane can become ready:

- **In `ate-system`**: Secrets `actor-id-ca-pool`, `actor-id-ca-certs`, `actor-id-jwt-pool`,
  `egress-mitm-ca-pool`, `postgres-server-ca`, and `ate-api-server-secret-envvars`; ConfigMaps
  `ate-api-config`, `ate-api-authentication`, and `ate-api-server-envvars` (PostgreSQL connection
  and snapshot store).
- **In `podcertificate-controller-system`**: Secrets `pod-identity-ca-pool`, `service-dns-ca-pool`,
  and `postgres-ca-pool`.
- **Cluster APIs**: The cluster must serve `certificates.k8s.io/v1beta1` `PodCertificateRequest`
  and `ClusterTrustBundle`.

## Next Steps

- [Resource Scopes & Lifecycle](/guide/resource-scopes) - Deletion scopes for cluster-scoped resources
- [Kubernetes Factories](/api/kubernetes/) - Core Kubernetes resource factories
- [CloudNativePG](/api/cnpg/) - External PostgreSQL database clusters
- [Import Patterns](/api/imports) - All TypeKro subpath exports

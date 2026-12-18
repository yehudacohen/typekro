---
title: Rivet
description: Self-hosted Rivet engine control-plane factories and KRO ResourceGraphDefinitions
---

# Rivet

Deploy a self-hosted [Rivet](https://rivet.gg) engine control plane on Kubernetes
with either a direct-mode composable factory (`createRivetControlPlaneResources`)
or KRO `ResourceGraphDefinition` graphs (`rivetControlPlane`, `rivetControlPlaneS3`,
`rivetControlPlaneAdminToken`).

Verified against Rivet engine **3.1.3** (`docker.io/rivetdev/engine:3.1.3`).

## Installation

```typescript
import {
  createRivetControlPlaneResources,
  rivetControlPlane,
  rivetControlPlaneS3,
  rivetControlPlaneAdminToken,
} from 'typekro/rivet';
```

The integration is a subpath export only. The root `typekro` entry does not
re-export it.

## Quick example

### Direct-mode HA control plane (S3 workload identity)

```typescript
import { createRivetControlPlaneResources } from 'typekro/rivet';

const rivet = createRivetControlPlaneResources({
  name: 'rivet',
  namespace: 'platform-rivet',
  replicas: 3,
  diskSize: '20Gi',
  storageClassName: 'gp3',
  objectStorage: {
    kind: 's3',
    bucket: 'example-rivet-state',
    region: 'us-east-1',
    prefix: 'rivet/control-plane',
  },
  serviceAccountAnnotations: {
    'eks.amazonaws.com/role-arn': 'arn:aws:iam::111122223333:role/rivet-object-storage',
  },
  namespacePools: [
    { namespace: 'default', pools: ['actors', 'events', 'workflows'] },
  ],
});
```

### KRO ResourceGraphDefinition

```typescript
import { rivetControlPlaneS3 } from 'typekro/rivet';

const factory = rivetControlPlaneS3.factory('kro', { namespace: 'platform-rivet' });

await factory.deploy({
  name: 'rivet',
  namespace: 'platform-rivet',
  image: 'docker.io/rivetdev/engine:3.1.3',
  diskSize: '20Gi',
  pool: 'actors',
  serviceAccountName: 'rivet',
  s3Bucket: 'example-rivet-state',
  s3Region: 'us-east-1',
  s3Prefix: 'rivet/control-plane',
  // Optional: omit to let Rivet auto-size its cold-store disk cache from PVC free space.
  coldStoreDiskCacheBytes: '12884901888',
});
```

## Available exports

| Export | Description |
| --- | --- |
| `createRivetControlPlaneResources(options)` | Composable direct-mode factory producing API/peer Services, NetworkPolicy, StatefulSet, optional ServiceAccount and PDB, and namespace/pool bootstrap Job |
| `rivetStorageDiskBudgets(diskSize)` | Computes bounded per-replica log-shard and cold-store cache byte budgets from a Kubernetes storage quantity (supports binary `Ki..Ei`, SI `k..E`, decimals, and plain bytes) |
| `rivetS3ColdStoreDiskCacheBytes(diskSize)` | Computes bounded SlateDB cold-store local disk cache bytes for S3-backed replicas while preserving `>= 4 GiB` reserve + `>= 2 GiB` log headroom (`max(6 GiB, 40%)`, capped at `12 GiB`; returns `undefined` on `<= 6Gi` or unparseable quantities so Rivet auto-sizes) |
| `buildRivetPartitionProvisionArgs(options)` | Builds `rivet-engine storage partition provision` CLI args for fresh multi-replica clusters with validated worker UUIDs (defaults to `8` partitions; refuses non-empty manifests) |
| `RIVET_DEFAULT_INITIAL_PARTITIONS` | Default initial partition count (`8`) used by `buildRivetPartitionProvisionArgs` for fresh multi-replica clusters (single-node clusters use `autoProvisionPartitions`) |
| `RIVET_DEFAULT_BALANCING_PARTITIONS_PER_CORE` | Default per-core tablet balancer cap (`1`) |
| `RIVET_DEFAULT_BALANCING_MISSING_WORKER_MS` | Default missing-worker grace period (`600000 ms` / 10m) before tablet rebalancing evicts an unreachable worker |
| `rivetControlPlane` | Single-node file-system KRO `ResourceGraphDefinition` (`RivetControlPlane`) |
| `rivetControlPlaneS3` | S3 workload-identity KRO `ResourceGraphDefinition` (`RivetControlPlaneS3`, with optional `coldStoreDiskCacheBytes` override) |
| `rivetControlPlaneAdminToken` | Direct-mode `Opaque` admin-token `Secret` resource graph |
| `RIVET_DEFAULT_ENGINE_IMAGE` | Pinned multi-arch Rivet engine `3.1.3` digest |
| `RIVET_STARTUP_ORPHAN_GUARD_SCRIPT` | Non-destructive `/bin/sh` startup wrapper that prunes verified empty `volume_seq=0` WAL stubs |
| `RIVET_STORAGE_OVERLOAD_RETRY` | Log-shard overload backoff hint (`3000 ms`) |
| `RIVET_NODE_CONNECT_ADMISSION_DEFAULTS` | Pegboard runner-connect admission limits (`20/s`, burst `40`, retry `2000 ms`) |
| `RIVET_STORAGE_RETENTION_DEFAULTS` | Bounded event/heartbeat retention and disk-cache settings for file-system storage |
| `RIVET_S3_COLD_STORE_DEFAULTS` | Coalesced S3 cold-store flush (`300 s`), multi-batch-safe memtable flush throttle (`30 s` for `1,024`-record stop-readiness drains inside the `480 s` stop timeout), compaction, local disk-cache, and background cold-read settings |

## Resources created by `createRivetControlPlaneResources`

- **API Service (`ClusterIP`, port `6420`)** with `trafficDistribution: 'PreferSameZone'`.
- **Headless peer Service (`clusterIP: 'None'`, port `6421`)** with `publishNotReadyAddresses: true`.
- **Peer-isolation `NetworkPolicy`** restricting unauthenticated peer port `6421` to engine pods while leaving API port `6420` open to cluster callers.
- **`StatefulSet`** with `podManagementPolicy: 'Parallel'`, `terminationGracePeriodSeconds: 660`, `/health` startup/liveness probes, `/ready` readiness probe, `karpenter.sh/do-not-disrupt: 'true'` default pod annotation, per-replica `log` PVC mounted at `/var/lib/rivet`, and the non-destructive startup orphan guard wrapper.
- **Workload-identity `ServiceAccount`** (automatically created when `objectStorage.kind === 's3'` unless `createServiceAccount: false`). Static AWS access keys are rejected at build time.
- **`PodDisruptionBudget`** (`maxUnavailable: 1`), required pod anti-affinity, and zone `topologySpreadConstraints` when `replicas > 1`.
- **Idempotent namespace and runner-pool bootstrap `Job`** with a deterministic 8-hex name suffix that rotates whenever namespaces, pools, object storage, or Job pod-template inputs change. Its labels are distinct from engine pod labels so engine Services, NetworkPolicies, and PDBs never select it.

## Object storage rules

- **Single-node (`replicas === 1`)**: defaults to `{ kind: 'file-system', path: '/var/lib/rivet/objects' }`, enabling `AUTO_PROVISION_PARTITIONS=1`, disabling multi-worker balancing, and applying bounded disk/retention limits derived from `diskSize`.
- **Multi-replica (`replicas > 1`)**: requires `{ kind: 's3', bucket, region, prefix?, endpoint? }` authenticated via workload identity (EKS Pod Identity or IRSA). File-system object storage and static AWS credential fields are rejected with `ValidationError`.

## Admin token prerequisite

Engine pods read `RIVET__AUTH__ADMIN_TOKEN` from `${tokenSecretName}` (default `${name}-token`, key `token`). Provision the Secret separately (for example via External Secrets Operator or `rivetControlPlaneAdminToken` in direct mode) and pass it via `dependsOn` when ordering is required.

## See also

- [Rivet documentation](https://rivet.gg/docs)
- [Core API overview](/api/)

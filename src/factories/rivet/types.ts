import type {
  V1JobSpec,
  V1JobStatus,
  V1NetworkPolicySpec,
  V1PodDisruptionBudgetSpec,
  V1PodDisruptionBudgetStatus,
  V1ServiceAccount,
  V1ServiceSpec,
  V1ServiceStatus,
  V1StatefulSetSpec,
  V1StatefulSetStatus,
} from '@kubernetes/client-node';
import { type } from 'arktype';
import type { Enhanced, KubernetesResource } from '../../core/types/index.js';

/** File-system primary object-storage configuration (single-replica only). */
export interface RivetControlPlaneFileSystemObjectStorage {
  readonly kind: 'file-system';
  /** Local object-storage path inside the engine PVC. Defaults to `/var/lib/rivet/objects`. */
  readonly path?: string;
}

/** S3 or S3-compatible primary object-storage configuration using workload identity. */
export interface RivetControlPlaneS3ObjectStorage {
  readonly kind: 's3';
  /** Existing S3 or S3-compatible bucket name (static AWS keys are forbidden). */
  readonly bucket: string;
  /** Cloud region (for example `us-east-1`) or S3-compatible provider region. */
  readonly region: string;
  /** Optional relative key prefix inside the bucket (no leading/trailing `/` or `..`). */
  readonly prefix?: string;
  /** Optional custom S3-compatible `http(s)` endpoint URL without embedded credentials. */
  readonly endpoint?: string;
}

/** Primary object-storage backend for Rivet actor state. */
export type RivetControlPlaneObjectStorage =
  | RivetControlPlaneFileSystemObjectStorage
  | RivetControlPlaneS3ObjectStorage;

/** Rivet engine namespace and worker pools to bootstrap after readiness. */
export interface RivetControlPlaneNamespacePools {
  /** Rivet engine namespace (for example `default` or a tenant namespace). */
  readonly namespace: string;
  /** Worker pools to configure with `drain_on_version_upgrade: true`. */
  readonly pools: readonly string[];
}

/** Kubernetes pod toleration applied to Rivet engine pods. */
export interface RivetControlPlaneToleration {
  readonly key: string;
  readonly operator: 'Equal' | 'Exists';
  readonly value?: string;
  readonly effect: 'NoSchedule' | 'PreferNoSchedule' | 'NoExecute';
}

/** Kubernetes container resource requests and limits for the engine container. */
export interface RivetControlPlaneResourcesSpec {
  readonly requests?: Readonly<Record<string, string>>;
  readonly limits?: Readonly<Record<string, string>>;
}

/** Per-replica storage disk budgets derived from a Kubernetes storage quantity. */
export interface RivetStorageDiskBudgets {
  readonly logShardMaxDiskBytes: number;
  readonly logShardMaxRetainedPayloadBytes: number;
  readonly coldStoreDiskCacheBytes: number;
}

/** Options for {@link buildRivetPartitionProvisionArgs}. */
export interface RivetPartitionProvisionOptions {
  /** Number of initial partitions to provision on an empty cluster. Defaults to `8`. */
  readonly partitions?: number;
  /** Worker IDs participating in the initial cluster placement (at least one). */
  readonly workers: readonly string[];
  /** Optional coordinator request concurrency for provisioning (`--concurrency`). */
  readonly concurrency?: number;
}

/** Dependency accepted by {@link RivetControlPlaneOptions.dependsOn}. */
export type RivetControlPlaneDependency =
  | string
  | KubernetesResource
  | { readonly __compositionId: string };

/** Options for {@link createRivetControlPlaneResources}. */
export interface RivetControlPlaneOptions {
  /** Workload and ClusterIP API Service name (max 32 characters). */
  readonly name: string;
  /** Kubernetes namespace hosting the control plane. */
  readonly namespace: string;
  /** Pinned Rivet engine container image. Defaults to `RIVET_DEFAULT_ENGINE_IMAGE`. */
  readonly image?: string;
  /** Pinned curl container image for the namespace/pool bootstrap Job. */
  readonly curlImage?: string;
  /** StatefulSet replica count (`1` for single-node, `3+` for HA). Defaults to `1`. */
  readonly replicas?: number;
  /** Persistent volume size per engine replica (for example `50Gi`). Defaults to `50Gi`. */
  readonly diskSize?: string;
  /** Kubernetes StorageClass name for the engine data PVC. Omit for cluster default. */
  readonly storageClassName?: string;
  /** Graceful shutdown period in seconds (minimum `30`). Defaults to `660`. */
  readonly terminationGracePeriodSeconds?: number;
  /** Storage partition count to auto-provision on startup. Defaults to `initialPartitions` (`1`) when `replicas === 1`. */
  readonly autoProvisionPartitions?: number;
  /** Initial partition count for fresh clusters (`1` for single-node, `8` for multi-replica). Never alters an existing manifest. */
  readonly initialPartitions?: number;
  /** Whether Rivet's multi-worker tablet balancer is enabled. Defaults to `replicas > 1`. */
  readonly storageBalancingEnabled?: boolean;
  /** Milliseconds before the balancer treats a missing worker as lost. Defaults to `600000` (10m). */
  readonly missingWorkerMs?: number;
  /** Max partitions per CPU core for automatic tablet balancing. Defaults to `1`. */
  readonly partitionsPerCore?: number;
  /** Explicit log-shard disk budget in bytes for file-system object storage. */
  readonly logShardMaxDiskBytes?: number;
  /** Explicit cold-store disk cache budget in bytes. Defaults to PVC-derived budget (`60%` up to `12GiB` on S3). */
  readonly coldStoreDiskCacheBytes?: number;
  /** Kubernetes Secret holding the engine admin token. Defaults to `${name}-token`. */
  readonly tokenSecretName?: string;
  /** Key within `tokenSecretName` holding the admin token. Defaults to `token`. */
  readonly tokenSecretKey?: string;
  /** Primary object-storage backend. Defaults to file-system; S3 is required when `replicas > 1`. */
  readonly objectStorage?: RivetControlPlaneObjectStorage;
  /** ServiceAccount bound to engine pods. Defaults to `name` when `objectStorage.kind === 's3'`. */
  readonly serviceAccountName?: string;
  /** Annotations added to the created ServiceAccount (for example IRSA role ARN). */
  readonly serviceAccountAnnotations?: Readonly<Record<string, string>>;
  /** Whether to create the engine ServiceAccount when resolved. Defaults to `true`. */
  readonly createServiceAccount?: boolean;
  /** Rivet namespaces and worker pools to ensure and configure after engine readiness. */
  readonly namespacePools: readonly RivetControlPlaneNamespacePools[];
  /** Pod tolerations applied to engine pods. */
  readonly tolerations?: readonly RivetControlPlaneToleration[];
  /** Node selector applied to engine pods. */
  readonly nodeSelector?: Readonly<Record<string, string>>;
  /** Soft availability-zone preference when `topology.kubernetes.io/zone` is not hard-pinned. */
  readonly preferredAvailabilityZone?: string;
  /** Add a preferred podAntiAffinity away from CloudNativePG primary pods. */
  readonly avoidPostgresPrimary?: boolean;
  /** Required anti-affinity topology key across replicas when `replicas > 1`. */
  readonly spreadTopologyKey?: string;
  /** Optional Kubernetes PriorityClass name for engine pods. */
  readonly priorityClassName?: string;
  /** Pod template annotations merged over `{ 'karpenter.sh/do-not-disrupt': 'true' }`. */
  readonly podAnnotations?: Readonly<Record<string, string>>;
  /** Container CPU/memory requests and limits for the engine container. */
  readonly resources?: RivetControlPlaneResourcesSpec;
  /** Prerequisite resources that must be ready before engine pods and bootstrap Jobs start. */
  readonly dependsOn?: readonly RivetControlPlaneDependency[];
}

/** Resource handles returned by {@link createRivetControlPlaneResources}. */
export interface RivetControlPlaneResourceHandles {
  readonly serviceAccount?: Enhanced<V1ServiceAccount, unknown>;
  readonly api: Enhanced<V1ServiceSpec, V1ServiceStatus>;
  readonly peers: Enhanced<V1ServiceSpec, V1ServiceStatus>;
  readonly peerIsolation: Enhanced<V1NetworkPolicySpec, object>;
  readonly disruptionBudget?: Enhanced<V1PodDisruptionBudgetSpec, V1PodDisruptionBudgetStatus>;
  readonly engines: Enhanced<V1StatefulSetSpec, V1StatefulSetStatus>;
  readonly configure: Enhanced<V1JobSpec, V1JobStatus>;
  readonly nodeEndpoint: string;
  /** Resolved initial partition target for fresh cluster provisioning (`1` for single-node, `8` by default for multi-replica). */
  readonly initialPartitions: number;
}

/** ArkType spec schema for the single-node file-system `rivetControlPlane` RGD. */
export const RivetControlPlaneSpec = type({
  name: type(/^[a-z](?:[-a-z0-9]*[a-z0-9])?$/).and('string <= 32'),
  namespace: type(/^[a-z0-9](?:[-a-z0-9]*[a-z0-9])?$/).and('string <= 63'),
  image: 'string',
  diskSize: 'string',
  pool: type(/^[a-z0-9](?:[-a-z0-9]*[a-z0-9])?$/).and('string <= 16'),
});

/** Inferred spec type for `rivetControlPlane`. */
export type RivetControlPlaneConfig = typeof RivetControlPlaneSpec.infer;

/** ArkType spec schema for the S3-backed `rivetControlPlaneS3` RGD. */
export const RivetControlPlaneS3Spec = type({
  name: type(/^[a-z](?:[-a-z0-9]*[a-z0-9])?$/).and('string <= 32'),
  namespace: type(/^[a-z0-9](?:[-a-z0-9]*[a-z0-9])?$/).and('string <= 63'),
  image: 'string',
  diskSize: 'string',
  pool: type(/^[a-z0-9](?:[-a-z0-9]*[a-z0-9])?$/).and('string <= 16'),
  serviceAccountName: type(/^[a-z0-9](?:[-a-z0-9]*[a-z0-9])?$/).and('string <= 63'),
  s3Bucket: type(/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/).and('string <= 63'),
  s3Region: type(/^[a-z0-9][a-z0-9-]{0,62}$/).and('string <= 63'),
  s3Prefix: type(/^[A-Za-z0-9](?:[A-Za-z0-9._/-]*[A-Za-z0-9._-])?$/).and('string <= 256'),
});

/** Inferred spec type for `rivetControlPlaneS3`. */
export type RivetControlPlaneS3Config = typeof RivetControlPlaneS3Spec.infer;

/** ArkType status schema shared by `rivetControlPlane` and `rivetControlPlaneS3`. */
export const RivetControlPlaneStatus = type({
  ready: 'boolean',
  nodeEndpoint: 'string',
});

/** Inferred status type for `rivetControlPlane` and `rivetControlPlaneS3`. */
export type RivetControlPlaneStatusOutput = typeof RivetControlPlaneStatus.infer;

/** ArkType spec schema for the `rivetControlPlaneAdminToken` direct-mode Secret graph. */
export const RivetControlPlaneAdminTokenSpec = type({
  name: type(/^[a-z](?:[-a-z0-9]*[a-z0-9])?$/).and('string <= 32'),
  namespace: type(/^[a-z0-9](?:[-a-z0-9]*[a-z0-9])?$/).and('string <= 63'),
  token: 'string',
});

/** Inferred spec type for `rivetControlPlaneAdminToken`. */
export type RivetControlPlaneAdminTokenConfig = typeof RivetControlPlaneAdminTokenSpec.infer;

/** ArkType status schema for `rivetControlPlaneAdminToken`. */
export const RivetControlPlaneAdminTokenStatus = type({
  secretName: 'string',
});

/** Inferred status type for `rivetControlPlaneAdminToken`. */
export type RivetControlPlaneAdminTokenStatusOutput =
  typeof RivetControlPlaneAdminTokenStatus.infer;

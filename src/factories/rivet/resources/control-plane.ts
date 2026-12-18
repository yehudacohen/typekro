// Direct-mode composable TypeKro factory for a self-hosted Rivet engine control
// plane, following Rivet's Kubernetes self-hosting guidelines.

import type {
  V1Affinity,
  V1EnvVar,
  V1PodDisruptionBudgetSpec,
  V1PodDisruptionBudgetStatus,
  V1ResourceRequirements,
  V1ServiceAccount,
  V1Toleration,
} from '@kubernetes/client-node';
import { ValidationError } from '../../../core/errors.js';
import type { Enhanced } from '../../../core/types/index.js';
import { networkPolicy } from '../../kubernetes/networking/network-policy.js';
import { service } from '../../kubernetes/networking/service.js';
import { podDisruptionBudget } from '../../kubernetes/policy/pod-disruption-budget.js';
import { serviceAccount } from '../../kubernetes/rbac/service-account.js';
import { job } from '../../kubernetes/workloads/job.js';
import { statefulSet } from '../../kubernetes/workloads/stateful-set.js';
import {
  RIVET_API_PORT,
  RIVET_DEFAULT_BALANCING_MISSING_WORKER_MS,
  RIVET_DEFAULT_BALANCING_PARTITIONS_PER_CORE,
  RIVET_DEFAULT_COLD_STORE_DISK_CACHE_BYTES,
  RIVET_DEFAULT_CURL_IMAGE,
  RIVET_DEFAULT_ENGINE_IMAGE,
  RIVET_DEFAULT_INITIAL_PARTITIONS,
  RIVET_DEFAULT_LOG_SHARD_MAX_DISK_BYTES,
  RIVET_DEFAULT_LOG_SHARD_MAX_RETAINED_PAYLOAD_BYTES,
  RIVET_DEFAULT_TERMINATION_GRACE_PERIOD_SECONDS,
  RIVET_LOG_DIRECTORY,
  RIVET_LOG_VOLUME_NAME,
  RIVET_NODE_CONNECT_ADMISSION_DEFAULTS,
  RIVET_PEER_PORT,
  RIVET_S3_COLD_STORE_DEFAULTS,
  RIVET_STARTUP_ORPHAN_GUARD_SCRIPT,
  RIVET_STORAGE_OVERLOAD_RETRY,
  RIVET_STORAGE_RETENTION_DEFAULTS,
} from '../constants.js';
import type {
  RivetControlPlaneObjectStorage,
  RivetControlPlaneOptions,
  RivetControlPlaneResourceHandles,
  RivetControlPlaneResourcesSpec,
  RivetControlPlaneToleration,
  RivetPartitionProvisionOptions,
  RivetStorageDiskBudgets,
} from '../types.js';

const ZONE_LABEL = 'topology.kubernetes.io/zone';
const HOSTNAME_LABEL = 'kubernetes.io/hostname';

// Prevent voluntary Karpenter consolidation/drift/expiry drains on stateful engine pods by default.
const RIVET_DEFAULT_POD_ANNOTATIONS: Readonly<Record<string, string>> = {
  'karpenter.sh/do-not-disrupt': 'true',
};

const DNS_LABEL = /^[a-z0-9](?:[-a-z0-9]*[a-z0-9])?$/u;
const S3_BUCKET_NAME = /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/u;
const IPV4_LITERAL = /^\d{1,3}(?:\.\d{1,3}){3}$/u;
const S3_REGION = /^[a-z0-9][a-z0-9-]{0,62}$/u;
const S3_PREFIX = /^[A-Za-z0-9](?:[A-Za-z0-9._/-]*[A-Za-z0-9._-])?$/u;
const FORBIDDEN_CREDENTIAL_KEY =
  /^(?:accesskeyid|secretaccesskey|sessiontoken|access_key_id|secret_access_key|session_token|aws_access_key_id|aws_secret_access_key|credentials)$/iu;
const AWS_STATIC_KEY_VALUE = /(?:AKIA|ASIA)[A-Z0-9]{16}/u;

const KIB = 1024;
const MIB = 1024 * KIB;
const GIB = 1024 * MIB;
const TIB = 1024 * GIB;
const PIB = 1024 * TIB;
const EIB = 1024 * PIB;

const STORAGE_UNIT_BYTES: Readonly<Record<string, number>> = {
  Ki: KIB,
  Mi: MIB,
  Gi: GIB,
  Ti: TIB,
  Pi: PIB,
  Ei: EIB,
  k: 1_000,
  K: 1_000,
  M: 1_000_000,
  G: 1_000_000_000,
  T: 1_000_000_000_000,
  P: 1_000_000_000_000_000,
  E: 1_000_000_000_000_000_000,
};

const STORAGE_QUANTITY_PATTERN = /^(\d+(?:\.\d+)?|\.\d+)(Ki|Mi|Gi|Ti|Pi|Ei|k|K|M|G|T|P|E)?$/u;
const WORKER_UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

const CONFIGURE_RIVET_SCRIPT = [
  'set -eu',
  'try=0',
  'until curl -fsS -o /dev/null "$RIVET_ENDPOINT/health"; do',
  '  try=$((try + 1))',
  '  if [ "$try" -ge 30 ]; then echo "rivet engine not healthy after $try tries" >&2; exit 1; fi',
  '  sleep $((try < 10 ? try : 10))',
  'done',
  'try=0',
  'until curl -fsS -o /dev/null -H "authorization: Bearer $RIVET_TOKEN" "$RIVET_ENDPOINT/namespaces"; do',
  '  try=$((try + 1))',
  '  if [ "$try" -ge 30 ]; then echo "rivet engine storage not ready after $try tries" >&2; exit 1; fi',
  '  sleep $((try < 10 ? try : 10))',
  'done',
  'for ns in $RIVET_NAMESPACES; do',
  '  try=0',
  '  while true; do',
  '    code=$(curl -sS -o /tmp/rivet-ns.out -w "%{http_code}" -X POST -H "authorization: Bearer $RIVET_TOKEN" -H "content-type: application/json" --data "{\\"name\\":\\"$ns\\"}" "$RIVET_ENDPOINT/namespaces" || echo "000")',
  '    if [ "$code" = "200" ] || [ "$code" = "201" ] || [ "$code" = "409" ]; then break; fi',
  '    if curl -fsS -H "authorization: Bearer $RIVET_TOKEN" "$RIVET_ENDPOINT/namespaces?name=$ns" | grep -Fq "\\"name\\":\\"$ns\\""; then break; fi',
  '    try=$((try + 1))',
  '    if [ "$try" -ge 30 ]; then echo "rivet namespace $ns was not created after $try tries (HTTP $code)" >&2; exit 1; fi',
  '    sleep $((try < 10 ? try : 10))',
  '  done',
  'done',
  'for entry in $RIVET_NAMESPACE_POOLS; do',
  // biome-ignore lint/suspicious/noTemplateCurlyInString: POSIX shell parameter expansion.
  '  ns=${entry%%:*}',
  // biome-ignore lint/suspicious/noTemplateCurlyInString: POSIX shell parameter expansion.
  '  pool=${entry#*:}',
  '  try=0',
  '  until curl -fsS -o /dev/null -X PUT -H "authorization: Bearer $RIVET_TOKEN" -H "content-type: application/json" --data \'{"drain_on_version_upgrade":true}\' "$RIVET_ENDPOINT/pools/$pool?namespace=$ns"; do',
  '    try=$((try + 1))',
  '    if [ "$try" -ge 30 ]; then echo "rivet pool $ns/$pool was not configured after $try tries" >&2; exit 1; fi',
  '    sleep $((try < 10 ? try : 10))',
  '  done',
  '  echo "rivet pool $ns/$pool configured after $((try + 1)) tries"',
  'done',
].join('\n');

// Deterministic 8-hex-character FNV-1a digest for Kubernetes Job immutability naming.
function shortDeterministicHash(input: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

function assertDnsLabel(value: string, field: string, resourceName: string): string {
  if (!DNS_LABEL.test(value) || value.length > 63) {
    throw new ValidationError(
      `Rivet control plane ${field} ${JSON.stringify(value)} must be a lowercase DNS label.`,
      'RivetControlPlane',
      resourceName,
      field
    );
  }
  return value;
}

function parseKubernetesStorageBytes(quantity: string): number | undefined {
  const match = STORAGE_QUANTITY_PATTERN.exec(quantity.trim());
  if (!match) return undefined;
  const amount = Number(match[1]);
  const unit = match[2];
  const multiplier = unit === undefined ? 1 : STORAGE_UNIT_BYTES[unit];
  if (multiplier === undefined) return undefined;
  const bytes = amount * multiplier;
  if (!Number.isFinite(bytes) || bytes <= 0) return undefined;
  return Math.floor(bytes);
}

/**
 * Builds the `rivet-engine` CLI arguments for fresh multi-worker cluster partition
 * provisioning (`storage partition provision`). Defaults to `8` partitions
 * ({@link RIVET_DEFAULT_INITIAL_PARTITIONS}) so fresh clusters avoid 32-partition
 * cold-store overhead while never altering existing manifests.
 */
export function buildRivetPartitionProvisionArgs(
  options: RivetPartitionProvisionOptions
): readonly string[] {
  const partitions = options.partitions ?? RIVET_DEFAULT_INITIAL_PARTITIONS;
  if (!Number.isInteger(partitions) || partitions < 1) {
    throw new ValidationError(
      `Rivet partition provision count must be a positive integer (received ${String(partitions)}).`,
      'RivetControlPlane',
      'rivet',
      'partitions'
    );
  }
  if (options.workers.length === 0) {
    throw new ValidationError(
      'Rivet partition provision requires at least one worker UUID.',
      'RivetControlPlane',
      'rivet',
      'workers'
    );
  }
  const workers: string[] = [];
  for (const rawWorker of options.workers) {
    const worker = rawWorker.trim();
    if (!WORKER_UUID_PATTERN.test(worker)) {
      throw new ValidationError(
        `Rivet partition provision worker ID ${JSON.stringify(rawWorker)} must be a valid UUID.`,
        'RivetControlPlane',
        'rivet',
        'workers'
      );
    }
    workers.push(worker);
  }
  if (
    options.concurrency !== undefined &&
    (!Number.isInteger(options.concurrency) || options.concurrency < 1)
  ) {
    throw new ValidationError(
      `Rivet partition provision concurrency must be a positive integer (received ${String(options.concurrency)}).`,
      'RivetControlPlane',
      'rivet',
      'concurrency'
    );
  }
  return [
    'storage',
    'partition',
    'provision',
    '--partitions',
    String(partitions),
    ...(options.concurrency !== undefined ? ['--concurrency', String(options.concurrency)] : []),
    '--workers',
    ...workers,
  ];
}

/**
 * Derives a bounded SlateDB cold-store local disk cache budget for S3-backed
 * replicas from the PVC size while preserving Rivet 3.1.3's `>= 4 GiB` disk
 * reserve plus at least `2 GiB` usable log-shard headroom (`max(6 GiB, 40%)`),
 * clamped to `12 GiB`. Returns `undefined` when the PVC is unparseable or leaves
 * less than `256 MiB` after headroom (for example `<= 6Gi`) so the caller omits
 * the env var and lets Rivet auto-size safely.
 */
export function rivetS3ColdStoreDiskCacheBytes(diskSize: string): number | undefined {
  const bytes = parseKubernetesStorageBytes(diskSize);
  if (bytes === undefined) return undefined;
  const availableForCache = bytes - Math.max(6 * GIB, Math.floor(bytes * 0.4));
  if (availableForCache < 256 * MIB) return undefined;
  return Math.min(12 * GIB, Math.floor(availableForCache));
}

/**
 * Derives bounded per-replica log-shard and cold-store cache byte budgets from
 * a Kubernetes storage quantity (e.g. `5Gi`, `10Gi`, `20G`, `20.5Gi`), leaving
 * ~85% of the PVC available for file-system object storage and WAL data.
 */
export function rivetStorageDiskBudgets(diskSize: string): RivetStorageDiskBudgets {
  const bytes = parseKubernetesStorageBytes(diskSize);
  if (bytes === undefined) {
    return {
      logShardMaxDiskBytes: RIVET_DEFAULT_LOG_SHARD_MAX_DISK_BYTES,
      logShardMaxRetainedPayloadBytes: RIVET_DEFAULT_LOG_SHARD_MAX_RETAINED_PAYLOAD_BYTES,
      coldStoreDiskCacheBytes: RIVET_DEFAULT_COLD_STORE_DISK_CACHE_BYTES,
    };
  }
  const clamp = (value: number, min: number, max: number): number =>
    Math.min(max, Math.max(min, Math.floor(value)));
  const logShardMaxDiskBytes = clamp(bytes * 0.1, 256 * MIB, 4 * GIB);
  return {
    logShardMaxDiskBytes,
    logShardMaxRetainedPayloadBytes: clamp(logShardMaxDiskBytes * 0.25, 64 * MIB, 512 * MIB),
    coldStoreDiskCacheBytes: clamp(bytes * 0.05, 128 * MIB, 2 * GIB),
  };
}

function resolveObjectStorageEnv(
  storage: RivetControlPlaneObjectStorage | undefined,
  resourceName: string
): readonly { readonly name: string; readonly value: string }[] {
  if (storage === undefined) {
    return [
      {
        name: 'RIVET__OBJECT_STORAGE__PRIMARY__FILE_SYSTEM__PATH',
        value: '/var/lib/rivet/objects',
      },
    ];
  }
  for (const key of Object.keys(storage)) {
    if (FORBIDDEN_CREDENTIAL_KEY.test(key)) {
      throw new ValidationError(
        `Rivet object storage forbids static credential field ${JSON.stringify(key)}; authenticate via EKS Pod Identity or IRSA.`,
        'RivetControlPlane',
        resourceName,
        'objectStorage'
      );
    }
  }
  if (storage.kind === 'file-system') {
    const path = storage.path ?? '/var/lib/rivet/objects';
    if (!path.startsWith('/') || path.includes('..') || /[\s\0]/u.test(path)) {
      throw new ValidationError(
        `Rivet file-system object storage path ${JSON.stringify(path)} must be an absolute path without traversal.`,
        'RivetControlPlane',
        resourceName,
        'objectStorage.path'
      );
    }
    return [{ name: 'RIVET__OBJECT_STORAGE__PRIMARY__FILE_SYSTEM__PATH', value: path }];
  }
  if (storage.kind !== 's3') {
    const unsupported: never = storage;
    throw new ValidationError(
      `Rivet object storage configuration ${JSON.stringify(unsupported)} is not supported.`,
      'RivetControlPlane',
      resourceName,
      'objectStorage'
    );
  }
  if (
    !S3_BUCKET_NAME.test(storage.bucket) ||
    storage.bucket.includes('..') ||
    IPV4_LITERAL.test(storage.bucket)
  ) {
    throw new ValidationError(
      `Rivet S3 object storage bucket ${JSON.stringify(storage.bucket)} must be a valid S3 bucket name.`,
      'RivetControlPlane',
      resourceName,
      'objectStorage.bucket'
    );
  }
  if (!S3_REGION.test(storage.region)) {
    throw new ValidationError(
      `Rivet S3 object storage region ${JSON.stringify(storage.region)} must be a valid region identifier.`,
      'RivetControlPlane',
      resourceName,
      'objectStorage.region'
    );
  }
  const env: { readonly name: string; readonly value: string }[] = [
    { name: 'RIVET__OBJECT_STORAGE__PRIMARY__S3__BUCKET', value: storage.bucket },
    { name: 'RIVET__OBJECT_STORAGE__PRIMARY__S3__REGION', value: storage.region },
  ];
  if (storage.prefix !== undefined) {
    if (
      !S3_PREFIX.test(storage.prefix) ||
      storage.prefix.includes('..') ||
      storage.prefix.includes('//')
    ) {
      throw new ValidationError(
        `Rivet S3 object storage prefix ${JSON.stringify(storage.prefix)} must be a relative key prefix without leading/trailing slashes or traversal.`,
        'RivetControlPlane',
        resourceName,
        'objectStorage.prefix'
      );
    }
    env.push({ name: 'RIVET__OBJECT_STORAGE__PRIMARY__S3__PREFIX', value: storage.prefix });
  }
  if (storage.endpoint !== undefined) {
    let parsed: URL;
    try {
      parsed = new URL(storage.endpoint);
    } catch {
      throw new ValidationError(
        `Rivet S3 object storage endpoint ${JSON.stringify(storage.endpoint)} must be a valid http(s) URL.`,
        'RivetControlPlane',
        resourceName,
        'objectStorage.endpoint'
      );
    }
    if (
      (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') ||
      parsed.username !== '' ||
      parsed.password !== ''
    ) {
      throw new ValidationError(
        `Rivet S3 object storage endpoint ${JSON.stringify(storage.endpoint)} must use http(s) without embedded credentials.`,
        'RivetControlPlane',
        resourceName,
        'objectStorage.endpoint'
      );
    }
    env.push({ name: 'RIVET__OBJECT_STORAGE__PRIMARY__S3__ENDPOINT', value: storage.endpoint });
  }
  return env;
}

function validateAnnotations(
  annotations: Readonly<Record<string, string>> | undefined,
  subject: string,
  resourceName: string,
  field: string
): Record<string, string> | undefined {
  if (!annotations || Object.keys(annotations).length === 0) return undefined;
  const validated: Record<string, string> = {};
  for (const [key, value] of Object.entries(annotations)) {
    if (key.trim() === '' || typeof value !== 'string' || value.trim() === '') {
      throw new ValidationError(
        `Rivet ${subject} annotation ${JSON.stringify(key)} must have a non-empty key and value.`,
        'RivetControlPlane',
        resourceName,
        field
      );
    }
    if (FORBIDDEN_CREDENTIAL_KEY.test(key) || AWS_STATIC_KEY_VALUE.test(value)) {
      throw new ValidationError(
        `Rivet ${subject} annotation ${JSON.stringify(key)} must not contain static AWS credentials; use workload identity.`,
        'RivetControlPlane',
        resourceName,
        field
      );
    }
    validated[key] = value;
  }
  return validated;
}

function toKubernetesTolerations(
  tolerations: readonly RivetControlPlaneToleration[] | undefined
): V1Toleration[] {
  if (!tolerations) return [];
  return tolerations.map((toleration) => ({
    key: toleration.key,
    operator: toleration.operator,
    ...(toleration.value !== undefined ? { value: toleration.value } : {}),
    effect: toleration.effect,
  }));
}

function toKubernetesResources(resources: RivetControlPlaneResourcesSpec): V1ResourceRequirements {
  return {
    ...(resources.requests ? { requests: { ...resources.requests } } : {}),
    ...(resources.limits ? { limits: { ...resources.limits } } : {}),
  };
}

/**
 * Direct-mode composable TypeKro factory for a self-hosted Rivet engine control
 * plane: ClusterIP API Service (`:6420`), headless peer Service (`:6421`),
 * peer-isolation NetworkPolicy, StatefulSet with startup orphan guard, optional
 * ServiceAccount and PodDisruptionBudget, and an idempotent namespace/pool Job.
 *
 * @see docs/api/rivet/index.md
 */
export function createRivetControlPlaneResources(
  options: RivetControlPlaneOptions
): RivetControlPlaneResourceHandles {
  const name = assertDnsLabel(options.name, 'name', options.name || 'rivet');
  const namespace = assertDnsLabel(options.namespace, 'namespace', name);
  if (name.length > 32) {
    throw new ValidationError(
      `Rivet control plane name ${JSON.stringify(name)} must be at most 32 characters.`,
      'RivetControlPlane',
      name,
      'name'
    );
  }
  const replicas = options.replicas ?? 1;
  if (!Number.isInteger(replicas) || replicas < 1) {
    throw new ValidationError(
      `Rivet control plane replicas must be a positive integer (received ${String(replicas)}).`,
      'RivetControlPlane',
      name,
      'replicas'
    );
  }
  const terminationGracePeriodSeconds =
    options.terminationGracePeriodSeconds ?? RIVET_DEFAULT_TERMINATION_GRACE_PERIOD_SECONDS;
  if (!Number.isInteger(terminationGracePeriodSeconds) || terminationGracePeriodSeconds < 30) {
    throw new ValidationError(
      `Rivet control plane terminationGracePeriodSeconds must be an integer >= 30 (received ${String(terminationGracePeriodSeconds)}).`,
      'RivetControlPlane',
      name,
      'terminationGracePeriodSeconds'
    );
  }
  if (options.namespacePools.length === 0) {
    throw new ValidationError(
      'Rivet control plane requires at least one namespacePools entry.',
      'RivetControlPlane',
      name,
      'namespacePools'
    );
  }

  const normalizedPairs: string[] = [];
  const customNamespaces = new Set<string>();
  const seenPairs = new Set<string>();
  for (const entry of options.namespacePools) {
    const ns = assertDnsLabel(entry.namespace, 'Rivet namespace', name);
    if (entry.pools.length === 0) {
      throw new ValidationError(
        `Rivet namespace ${ns} must declare at least one pool.`,
        'RivetControlPlane',
        name,
        'namespacePools'
      );
    }
    if (ns !== 'default') customNamespaces.add(ns);
    for (const rawPool of entry.pools) {
      const pool = assertDnsLabel(rawPool, 'Rivet pool', name);
      const pair = `${ns}:${pool}`;
      if (!seenPairs.has(pair)) {
        seenPairs.add(pair);
        normalizedPairs.push(pair);
      }
    }
  }
  normalizedPairs.sort();
  const sortedCustomNamespaces = [...customNamespaces].sort();

  const image = options.image ?? RIVET_DEFAULT_ENGINE_IMAGE;
  const curlImage = options.curlImage ?? RIVET_DEFAULT_CURL_IMAGE;
  const diskSize = options.diskSize ?? '50Gi';
  const diskBudgets = rivetStorageDiskBudgets(diskSize);
  // Single-worker clusters auto-provision on boot; multi-worker clusters leave
  // `storage.auto_provision_partitions` unset by default (Rivet 3.1.3 warns if set on
  // multi-worker clusters and uses `storage partition provision` + balancer instead).
  const autoProvisionPartitions =
    options.autoProvisionPartitions ?? (replicas === 1 ? 1 : undefined);
  // One worker has nowhere to place replicas; several balance partitions across zones.
  const storageBalancingEnabled = options.storageBalancingEnabled ?? replicas > 1;
  const missingWorkerMs = options.missingWorkerMs ?? RIVET_DEFAULT_BALANCING_MISSING_WORKER_MS;
  const partitionsPerCore =
    options.partitionsPerCore ?? RIVET_DEFAULT_BALANCING_PARTITIONS_PER_CORE;
  // File-system object storage lives on the instance's own disk, so disk budgets leave it room.
  const sharedDisk = options.objectStorage?.kind !== 's3';
  const logShardMaxDiskBytes = options.logShardMaxDiskBytes ?? diskBudgets.logShardMaxDiskBytes;
  const logShardMaxRetainedPayloadBytes = diskBudgets.logShardMaxRetainedPayloadBytes;
  const coldStoreDiskCacheBytes =
    options.coldStoreDiskCacheBytes ??
    (sharedDisk ? diskBudgets.coldStoreDiskCacheBytes : rivetS3ColdStoreDiskCacheBytes(diskSize));
  if (
    autoProvisionPartitions !== undefined &&
    (!Number.isInteger(autoProvisionPartitions) || autoProvisionPartitions < 1)
  ) {
    throw new ValidationError(
      `Rivet control plane autoProvisionPartitions must be a positive integer (received ${String(autoProvisionPartitions)}).`,
      'RivetControlPlane',
      name,
      'autoProvisionPartitions'
    );
  }
  if (!Number.isInteger(missingWorkerMs) || missingWorkerMs < 1) {
    throw new ValidationError(
      `Rivet control plane missingWorkerMs must be a positive integer (received ${String(missingWorkerMs)}).`,
      'RivetControlPlane',
      name,
      'missingWorkerMs'
    );
  }
  if (!Number.isInteger(partitionsPerCore) || partitionsPerCore < 1) {
    throw new ValidationError(
      `Rivet control plane partitionsPerCore must be a positive integer (received ${String(partitionsPerCore)}).`,
      'RivetControlPlane',
      name,
      'partitionsPerCore'
    );
  }
  if (!Number.isInteger(logShardMaxDiskBytes) || logShardMaxDiskBytes < 1) {
    throw new ValidationError(
      `Rivet control plane logShardMaxDiskBytes must be a positive integer (received ${String(logShardMaxDiskBytes)}).`,
      'RivetControlPlane',
      name,
      'logShardMaxDiskBytes'
    );
  }
  if (
    coldStoreDiskCacheBytes !== undefined &&
    (!Number.isInteger(coldStoreDiskCacheBytes) || coldStoreDiskCacheBytes < 1)
  ) {
    throw new ValidationError(
      `Rivet control plane coldStoreDiskCacheBytes must be a positive integer (received ${String(coldStoreDiskCacheBytes)}).`,
      'RivetControlPlane',
      name,
      'coldStoreDiskCacheBytes'
    );
  }

  const tokenSecretName = options.tokenSecretName ?? `${name}-token`;
  const tokenSecretKey = options.tokenSecretKey ?? 'token';
  if (replicas > 1 && options.objectStorage?.kind !== 's3') {
    // Rivet's file-system object store belongs to one process and is never shared between
    // instances; every instance of a multi-replica cluster reads and writes the same bucket.
    throw new ValidationError(
      `Rivet control plane with ${String(replicas)} replicas needs shared S3 object storage; file-system object storage is single-instance only.`,
      'RivetControlPlane',
      name,
      'objectStorage'
    );
  }
  const objectStorageEnv = resolveObjectStorageEnv(options.objectStorage, name);
  const effectiveServiceAccountName =
    options.serviceAccountName !== undefined
      ? assertDnsLabel(options.serviceAccountName, 'serviceAccountName', name)
      : options.objectStorage?.kind === 's3'
        ? name
        : undefined;
  const validatedServiceAccountAnnotations = validateAnnotations(
    options.serviceAccountAnnotations,
    'ServiceAccount',
    name,
    'serviceAccountAnnotations'
  );
  const validatedPodAnnotations = validateAnnotations(
    options.podAnnotations,
    'pod',
    name,
    'podAnnotations'
  );
  const podAnnotations: Record<string, string> = {
    ...RIVET_DEFAULT_POD_ANNOTATIONS,
    ...validatedPodAnnotations,
  };
  const peerServiceName = `${name}-peers`;
  const labels = {
    'app.kubernetes.io/name': name,
    'app.kubernetes.io/part-of': 'rivet',
  };
  const endpoint = `http://${name}.${namespace}.svc.cluster.local:${RIVET_API_PORT}`;

  const engineServiceAccount: Enhanced<V1ServiceAccount, unknown> | undefined =
    effectiveServiceAccountName && options.createServiceAccount !== false
      ? serviceAccount({
          id: 'serviceAccount',
          apiVersion: 'v1',
          kind: 'ServiceAccount',
          metadata: {
            name: effectiveServiceAccountName,
            namespace,
            labels,
            ...(validatedServiceAccountAnnotations
              ? { annotations: validatedServiceAccountAnnotations }
              : {}),
          },
        })
      : undefined;

  const api = service({
    id: 'api',
    apiVersion: 'v1',
    kind: 'Service',
    metadata: { name, namespace, labels },
    spec: {
      type: 'ClusterIP',
      trafficDistribution: 'PreferSameZone',
      selector: labels,
      ports: [{ name: 'api', port: RIVET_API_PORT, targetPort: RIVET_API_PORT }],
    },
  });

  const peers = service({
    id: 'peers',
    apiVersion: 'v1',
    kind: 'Service',
    metadata: { name: peerServiceName, namespace, labels },
    spec: {
      clusterIP: 'None',
      publishNotReadyAddresses: true,
      selector: labels,
      ports: [{ name: 'peer', port: RIVET_PEER_PORT, targetPort: RIVET_PEER_PORT }],
    },
  });

  const preferredZone =
    options.preferredAvailabilityZone && !options.nodeSelector?.[ZONE_LABEL]
      ? options.preferredAvailabilityZone
      : undefined;
  const engineAffinity: V1Affinity | undefined =
    preferredZone || options.avoidPostgresPrimary || replicas > 1
      ? {
          ...(preferredZone
            ? {
                nodeAffinity: {
                  preferredDuringSchedulingIgnoredDuringExecution: [
                    {
                      weight: 100,
                      preference: {
                        matchExpressions: [
                          { key: ZONE_LABEL, operator: 'In', values: [preferredZone] },
                        ],
                      },
                    },
                  ],
                },
              }
            : {}),
          ...(options.avoidPostgresPrimary || replicas > 1
            ? {
                podAntiAffinity: {
                  // Every instance on its own machine (or declared fault domain such as NodePool).
                  ...(replicas > 1
                    ? {
                        requiredDuringSchedulingIgnoredDuringExecution: [
                          {
                            topologyKey: options.spreadTopologyKey ?? HOSTNAME_LABEL,
                            labelSelector: { matchLabels: labels },
                          },
                        ],
                      }
                    : {}),
                  ...(options.avoidPostgresPrimary
                    ? {
                        preferredDuringSchedulingIgnoredDuringExecution: [
                          {
                            weight: 100,
                            podAffinityTerm: {
                              topologyKey: HOSTNAME_LABEL,
                              namespaceSelector: {},
                              labelSelector: {
                                matchExpressions: [
                                  {
                                    key: 'cnpg.io/instanceRole',
                                    operator: 'In',
                                    values: ['primary'],
                                  },
                                ],
                              },
                            },
                          },
                        ],
                      }
                    : {}),
                },
              }
            : {}),
        }
      : undefined;

  const engineEnv: V1EnvVar[] = [
    { name: 'POD_IP', valueFrom: { fieldRef: { fieldPath: 'status.podIP' } } },
    {
      name: 'RIVET__AUTH__ADMIN_TOKEN',
      valueFrom: { secretKeyRef: { name: tokenSecretName, key: tokenSecretKey } },
    },
    { name: 'RIVET__STORAGE__LOG_DIRECTORY', value: RIVET_LOG_DIRECTORY },
    // The storage worker's failure domain is the node's zone, which Kubernetes copies onto the pod.
    {
      name: 'RIVET__STORAGE__ZONE',
      valueFrom: { fieldRef: { fieldPath: `metadata.labels['${ZONE_LABEL}']` } },
    },
    ...objectStorageEnv.map((entry) => ({ name: entry.name, value: entry.value })),
    ...(autoProvisionPartitions !== undefined
      ? [
          {
            name: 'RIVET__STORAGE__AUTO_PROVISION_PARTITIONS',
            value: String(autoProvisionPartitions),
          },
        ]
      : []),
    ...(storageBalancingEnabled !== undefined
      ? [
          {
            name: 'RIVET__STORAGE__BALANCING__ENABLED',
            value: String(storageBalancingEnabled),
          },
        ]
      : []),
    {
      name: 'RIVET__STORAGE__BALANCING__MISSING_WORKER_MS',
      value: String(missingWorkerMs),
    },
    {
      name: 'RIVET__STORAGE__BALANCING__PARTITIONS_PER_CORE',
      value: String(partitionsPerCore),
    },
    ...(coldStoreDiskCacheBytes !== undefined
      ? [
          {
            name: 'RIVET__STORAGE__COLD_STORE__DISK_CACHE_BYTES',
            value: String(coldStoreDiskCacheBytes),
          },
        ]
      : []),
    ...(sharedDisk
      ? [
          {
            name: 'RIVET__STORAGE__LOG_SHARD__MAX_DISK_BYTES',
            value: String(logShardMaxDiskBytes),
          },
          {
            name: 'RIVET__STORAGE__LOG_SHARD__MAX_RETAINED_PAYLOAD_BYTES',
            value: String(logShardMaxRetainedPayloadBytes),
          },
          ...RIVET_STORAGE_RETENTION_DEFAULTS.map((entry) => ({
            name: entry.name,
            value: entry.value,
          })),
        ]
      : RIVET_S3_COLD_STORE_DEFAULTS.map((entry) => ({
          name: entry.name,
          value: entry.value,
        }))),
    ...RIVET_STORAGE_OVERLOAD_RETRY.map((entry) => ({ name: entry.name, value: entry.value })),
    ...RIVET_NODE_CONNECT_ADMISSION_DEFAULTS.map((entry) => ({
      name: entry.name,
      value: entry.value,
    })),
    { name: 'RIVET__API_PEER__ADVERTISE_ADDRESS', value: '$(POD_IP):6421' },
    { name: 'RIVET__TELEMETRY__ENABLED', value: 'false' },
  ];

  const engines = statefulSet({
    id: 'engines',
    apiVersion: 'apps/v1',
    kind: 'StatefulSet',
    metadata: { name, namespace, labels },
    spec: {
      serviceName: peerServiceName,
      replicas,
      podManagementPolicy: 'Parallel',
      selector: { matchLabels: labels },
      template: {
        metadata: { labels, annotations: podAnnotations },
        spec: {
          ...(effectiveServiceAccountName
            ? { serviceAccountName: effectiveServiceAccountName }
            : {}),
          ...(options.priorityClassName ? { priorityClassName: options.priorityClassName } : {}),
          terminationGracePeriodSeconds,
          tolerations: toKubernetesTolerations(options.tolerations),
          ...(options.nodeSelector && Object.keys(options.nodeSelector).length > 0
            ? { nodeSelector: { ...options.nodeSelector } }
            : {}),
          ...(engineAffinity ? { affinity: engineAffinity } : {}),
          ...(replicas > 1
            ? options.spreadTopologyKey
              ? { topologySpreadConstraints: [] }
              : {
                  // One instance per zone before a second lands in any zone: a zone outage
                  // leaves a majority of every partition's replicas. When `spreadTopologyKey`
                  // is declared explicitly, required podAntiAffinity on that key already
                  // enforces at most one replica per fault domain without deadlocking
                  // cross-NodePool migrations.
                  topologySpreadConstraints: [
                    {
                      maxSkew: 1,
                      topologyKey: ZONE_LABEL,
                      whenUnsatisfiable: 'DoNotSchedule',
                      labelSelector: { matchLabels: labels },
                    },
                  ],
                }
            : {}),
          containers: [
            {
              name: 'engine',
              image,
              command: ['/bin/sh', '-c', RIVET_STARTUP_ORPHAN_GUARD_SCRIPT],
              ports: [
                { name: 'api', containerPort: RIVET_API_PORT },
                { name: 'peer', containerPort: RIVET_PEER_PORT },
              ],
              ...(options.resources ? { resources: toKubernetesResources(options.resources) } : {}),
              env: engineEnv,
              volumeMounts: [{ name: RIVET_LOG_VOLUME_NAME, mountPath: RIVET_LOG_DIRECTORY }],
              startupProbe: {
                httpGet: { path: '/health', port: RIVET_API_PORT },
                periodSeconds: 5,
                timeoutSeconds: 5,
                failureThreshold: 36,
              },
              readinessProbe: {
                httpGet: { path: '/ready', port: RIVET_API_PORT },
                initialDelaySeconds: 5,
                periodSeconds: 5,
                timeoutSeconds: 5,
                failureThreshold: 6,
              },
              livenessProbe: {
                httpGet: { path: '/health', port: RIVET_API_PORT },
                periodSeconds: 15,
                timeoutSeconds: 5,
                failureThreshold: 6,
              },
            },
          ],
        },
      },
      volumeClaimTemplates: [
        {
          metadata: { name: RIVET_LOG_VOLUME_NAME },
          spec: {
            accessModes: ['ReadWriteOnce'],
            ...(options.storageClassName ? { storageClassName: options.storageClassName } : {}),
            resources: { requests: { storage: diskSize } },
          },
        },
      ],
    },
  });

  // The Job is an API client, not an engine. Its pods carry their own name, so the API
  // Service never routes to them and the disruption budget, peer policy and the engines'
  // anti-affinity never count them; and it runs wherever ordinary pods run, so it never
  // needs a node from the engines' pool.
  const configureLabels = { ...labels, 'app.kubernetes.io/name': `${name}-configure` };
  const configureNodeSelector = { 'kubernetes.io/os': 'linux' };
  const configureTolerations: readonly RivetControlPlaneToleration[] = [];

  // Namespaces and pools live in the engine's storage, so a new object store
  // (a fresh cluster) or any change to the Job's immutable pod template
  // (image, labels, nodeSelector, tolerations) gets a new Job name so
  // Kubernetes Job updates never collide with 422 spec.template immutable.
  const configHash = shortDeterministicHash(
    JSON.stringify({
      namespaces: sortedCustomNamespaces,
      pairs: normalizedPairs,
      script: CONFIGURE_RIVET_SCRIPT,
      storage: objectStorageEnv,
      curlImage,
      labels: configureLabels,
      nodeSelector: configureNodeSelector,
      tolerations: configureTolerations,
    })
  );

  const configure = job({
    id: 'configure',
    apiVersion: 'batch/v1',
    kind: 'Job',
    metadata: {
      name: `${name}-configure-${configHash}`,
      namespace,
      labels: configureLabels,
    },
    spec: {
      backoffLimit: 3,
      activeDeadlineSeconds: 600,
      template: {
        metadata: { labels: configureLabels },
        spec: {
          restartPolicy: 'Never',
          nodeSelector: configureNodeSelector,
          ...(configureTolerations.length > 0
            ? { tolerations: toKubernetesTolerations(configureTolerations) }
            : {}),
          containers: [
            {
              name: 'configure-rivet',
              image: curlImage,
              env: [
                { name: 'RIVET_ENDPOINT', value: endpoint },
                { name: 'RIVET_NAMESPACES', value: sortedCustomNamespaces.join(' ') },
                { name: 'RIVET_NAMESPACE_POOLS', value: normalizedPairs.join(' ') },
                {
                  name: 'RIVET_TOKEN',
                  valueFrom: { secretKeyRef: { name: tokenSecretName, key: tokenSecretKey } },
                },
              ],
              command: ['sh', '-c', CONFIGURE_RIVET_SCRIPT],
            },
          ],
        },
      },
    },
  });

  // The peer port is plaintext and unauthenticated: only engine pods reach it.
  // The API port stays open to every caller in the cluster.
  const peerIsolation = networkPolicy({
    id: 'peerIsolation',
    apiVersion: 'networking.k8s.io/v1',
    kind: 'NetworkPolicy',
    metadata: { name: `${name}-peer`, namespace, labels },
    spec: {
      podSelector: { matchLabels: labels },
      policyTypes: ['Ingress'],
      ingress: [
        {
          _from: [{ podSelector: { matchLabels: labels } }],
          ports: [{ protocol: 'TCP', port: RIVET_PEER_PORT }],
        },
        { ports: [{ protocol: 'TCP', port: RIVET_API_PORT }] },
      ],
    },
  });

  // Voluntary disruptions (node drains, consolidation) take one instance at a time,
  // so every partition keeps a write majority.
  const disruptionBudget:
    | Enhanced<V1PodDisruptionBudgetSpec, V1PodDisruptionBudgetStatus>
    | undefined =
    replicas > 1
      ? podDisruptionBudget({
          id: 'disruptionBudget',
          apiVersion: 'policy/v1',
          kind: 'PodDisruptionBudget',
          metadata: { name, namespace, labels },
          spec: { maxUnavailable: 1, selector: { matchLabels: labels } },
        })
      : undefined;

  engines.dependsOn(peers);
  engines.dependsOn(peerIsolation);
  if (engineServiceAccount) {
    engines.dependsOn(engineServiceAccount);
  }
  for (const dependency of options.dependsOn ?? []) {
    engines.dependsOn(dependency);
    configure.dependsOn(dependency);
  }
  configure.dependsOn(engines);
  configure.dependsOn(api);

  return {
    ...(engineServiceAccount ? { serviceAccount: engineServiceAccount } : {}),
    api,
    peers,
    peerIsolation,
    ...(disruptionBudget ? { disruptionBudget } : {}),
    engines,
    configure,
    nodeEndpoint: endpoint,
  };
}

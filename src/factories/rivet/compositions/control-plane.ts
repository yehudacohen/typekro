// KRO ResourceGraphDefinitions for a self-hosted Rivet engine control plane
// (file-system object storage, S3 workload-identity object storage, and the
// direct-mode admin-token Secret graph).

import type { V1EnvVar } from '@kubernetes/client-node';
import { Cel } from '../../../core/references/cel.js';
import { toResourceGraph } from '../../../core/serialization/core.js';
import type { TypedResourceGraph } from '../../../core/types/deployment.js';
import { secret } from '../../kubernetes/config/secret.js';
import { service } from '../../kubernetes/networking/service.js';
import { serviceAccount } from '../../kubernetes/rbac/service-account.js';
import { job } from '../../kubernetes/workloads/job.js';
import { statefulSet } from '../../kubernetes/workloads/stateful-set.js';
import {
  RIVET_API_PORT,
  RIVET_DEFAULT_BALANCING_MISSING_WORKER_MS,
  RIVET_DEFAULT_BALANCING_PARTITIONS_PER_CORE,
  RIVET_DEFAULT_COLD_STORE_DISK_CACHE_BYTES,
  RIVET_DEFAULT_CURL_IMAGE,
  RIVET_DEFAULT_LOG_SHARD_MAX_DISK_BYTES,
  RIVET_DEFAULT_LOG_SHARD_MAX_RETAINED_PAYLOAD_BYTES,
  RIVET_DEFAULT_TERMINATION_GRACE_PERIOD_SECONDS,
  RIVET_LOG_DIRECTORY,
  RIVET_NODE_CONNECT_ADMISSION_DEFAULTS,
  RIVET_PEER_PORT,
  RIVET_S3_COLD_STORE_DEFAULTS,
  RIVET_STARTUP_ORPHAN_GUARD_SCRIPT,
  RIVET_STORAGE_OVERLOAD_RETRY,
  RIVET_STORAGE_RETENTION_DEFAULTS,
} from '../constants.js';
import {
  type RivetControlPlaneAdminTokenConfig,
  RivetControlPlaneAdminTokenSpec,
  RivetControlPlaneAdminTokenStatus,
  type RivetControlPlaneAdminTokenStatusOutput,
  type RivetControlPlaneConfig,
  type RivetControlPlaneS3Config,
  RivetControlPlaneS3Spec,
  RivetControlPlaneSpec,
  RivetControlPlaneStatus,
  type RivetControlPlaneStatusOutput,
} from '../types.js';

const RIVET_DEFAULT_POD_ANNOTATIONS: Readonly<Record<string, string>> = {
  'karpenter.sh/do-not-disrupt': 'true',
};

const POOL_CONFIGURE_SCRIPT =
  'try=0\nuntil curl -fsS -o /dev/null -X PUT -H "authorization: Bearer $RIVET_TOKEN" -H "content-type: application/json" --data \'{"drain_on_version_upgrade":true}\' "$RIVET_ENDPOINT/pools/$RIVET_POOL?namespace=default"; do\n  try=$((try + 1))\n  if [ "$try" -ge 30 ]; then echo "rivet pool $RIVET_POOL was not configured after $try tries" >&2; exit 1; fi\n  sleep $((try < 10 ? try : 10))\ndone\necho "rivet pool $RIVET_POOL configured after $((try + 1)) tries"';

interface RivetControlPlaneRgdBaseSpec {
  readonly name: string;
  readonly namespace: string;
  readonly image: string;
  readonly diskSize: string;
  readonly pool: string;
}

function createRivetControlPlaneRgdResources(
  spec: RivetControlPlaneRgdBaseSpec,
  objectStorageEnv: readonly { readonly name: string; readonly value: string }[],
  engineServiceAccount?: {
    readonly name: string;
    readonly handle: ReturnType<typeof serviceAccount>;
  }
) {
  const isS3 = engineServiceAccount !== undefined;
  const labels = {
    'app.kubernetes.io/name': spec.name,
    'app.kubernetes.io/part-of': 'rivet',
  };
  const api = service({
    id: 'api',
    apiVersion: 'v1',
    kind: 'Service',
    metadata: {
      name: spec.name,
      namespace: spec.namespace,
      labels,
    },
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
    metadata: {
      name: Cel.template('%s-peers', spec.name) as unknown as string,
      namespace: spec.namespace,
      labels,
    },
    spec: {
      clusterIP: 'None',
      publishNotReadyAddresses: true,
      selector: labels,
      ports: [{ name: 'peer', port: RIVET_PEER_PORT, targetPort: RIVET_PEER_PORT }],
    },
  });
  const engineEnv: V1EnvVar[] = [
    { name: 'POD_IP', valueFrom: { fieldRef: { fieldPath: 'status.podIP' } } },
    {
      name: 'RIVET__AUTH__ADMIN_TOKEN',
      valueFrom: {
        secretKeyRef: {
          name: Cel.template('%s-token', spec.name) as unknown as string,
          key: 'token',
        },
      },
    },
    { name: 'RIVET__STORAGE__LOG_DIRECTORY', value: RIVET_LOG_DIRECTORY },
    ...objectStorageEnv.map((entry) => ({ name: entry.name, value: entry.value })),
    { name: 'RIVET__STORAGE__AUTO_PROVISION_PARTITIONS', value: '1' },
    { name: 'RIVET__STORAGE__BALANCING__ENABLED', value: 'false' },
    {
      name: 'RIVET__STORAGE__BALANCING__MISSING_WORKER_MS',
      value: String(RIVET_DEFAULT_BALANCING_MISSING_WORKER_MS),
    },
    {
      name: 'RIVET__STORAGE__BALANCING__PARTITIONS_PER_CORE',
      value: String(RIVET_DEFAULT_BALANCING_PARTITIONS_PER_CORE),
    },
    ...(isS3
      ? []
      : [
          {
            name: 'RIVET__STORAGE__LOG_SHARD__MAX_DISK_BYTES',
            value: String(RIVET_DEFAULT_LOG_SHARD_MAX_DISK_BYTES),
          },
          {
            name: 'RIVET__STORAGE__LOG_SHARD__MAX_RETAINED_PAYLOAD_BYTES',
            value: String(RIVET_DEFAULT_LOG_SHARD_MAX_RETAINED_PAYLOAD_BYTES),
          },
          {
            name: 'RIVET__STORAGE__COLD_STORE__DISK_CACHE_BYTES',
            value: String(RIVET_DEFAULT_COLD_STORE_DISK_CACHE_BYTES),
          },
          ...RIVET_STORAGE_RETENTION_DEFAULTS.map((entry) => ({
            name: entry.name,
            value: entry.value,
          })),
        ]),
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
    metadata: {
      name: spec.name,
      namespace: spec.namespace,
      labels,
    },
    spec: {
      serviceName: Cel.template('%s-peers', spec.name) as unknown as string,
      replicas: 1,
      podManagementPolicy: 'Parallel',
      selector: { matchLabels: labels },
      template: {
        metadata: { labels, annotations: { ...RIVET_DEFAULT_POD_ANNOTATIONS } },
        spec: {
          ...(engineServiceAccount ? { serviceAccountName: engineServiceAccount.name } : {}),
          terminationGracePeriodSeconds: RIVET_DEFAULT_TERMINATION_GRACE_PERIOD_SECONDS,
          containers: [
            {
              name: 'engine',
              image: spec.image,
              command: ['/bin/sh', '-c', RIVET_STARTUP_ORPHAN_GUARD_SCRIPT],
              ports: [
                { name: 'api', containerPort: RIVET_API_PORT },
                { name: 'peer', containerPort: RIVET_PEER_PORT },
              ],
              env: engineEnv,
              volumeMounts: [{ name: 'data', mountPath: RIVET_LOG_DIRECTORY }],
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
          metadata: { name: 'data' },
          spec: {
            accessModes: ['ReadWriteOnce'],
            resources: { requests: { storage: spec.diskSize } },
          },
        },
      ],
    },
  });
  const pool = job({
    id: 'pool',
    apiVersion: 'batch/v1',
    kind: 'Job',
    metadata: {
      name: Cel.template('%s-pool-%s-0b24c1ba', spec.name, spec.pool) as unknown as string,
      namespace: spec.namespace,
      labels,
    },
    spec: {
      backoffLimit: 0,
      template: {
        metadata: { labels },
        spec: {
          restartPolicy: 'Never',
          containers: [
            {
              name: 'configure-pool',
              image: RIVET_DEFAULT_CURL_IMAGE,
              env: [
                {
                  name: 'RIVET_ENDPOINT',
                  value: Cel.template(
                    'http://%s.%s.svc.cluster.local:6420',
                    spec.name,
                    spec.namespace
                  ) as unknown as string,
                },
                { name: 'RIVET_POOL', value: spec.pool },
                {
                  name: 'RIVET_TOKEN',
                  valueFrom: {
                    secretKeyRef: {
                      name: Cel.template('%s-token', spec.name) as unknown as string,
                      key: 'token',
                    },
                  },
                },
              ],
              command: ['sh', '-c', POOL_CONFIGURE_SCRIPT],
            },
          ],
        },
      },
    },
  }).withReadyWhen(Cel.expr<boolean>('has(pool.status.succeeded) && pool.status.succeeded > 0'));
  engines.dependsOn(peers);
  if (engineServiceAccount) {
    engines.dependsOn(engineServiceAccount.handle);
  }
  pool.dependsOn(engines);
  pool.dependsOn(api);
  return { api, engines, peers, pool };
}

/**
 * Self-hosted Rivet engine as a KRO `ResourceGraphDefinition` using file-system
 * primary object storage on the engine PVC. Requires the `${name}-token` Secret.
 *
 * @see docs/api/rivet/index.md
 */
export const rivetControlPlane: TypedResourceGraph<
  RivetControlPlaneConfig,
  RivetControlPlaneStatusOutput
> = toResourceGraph(
  {
    name: 'rivet-control-plane',
    apiVersion: 'v1alpha1',
    kind: 'RivetControlPlane',
    spec: RivetControlPlaneSpec,
    status: RivetControlPlaneStatus,
  },
  (schema) =>
    createRivetControlPlaneRgdResources(schema.spec, [
      {
        name: 'RIVET__OBJECT_STORAGE__PRIMARY__FILE_SYSTEM__PATH',
        value: '/var/lib/rivet/objects',
      },
    ]),
  (_schema, resources) => ({
    ready: Cel.expr<boolean>(
      resources.engines.status.readyReplicas,
      ' == ',
      resources.engines.spec.replicas,
      ' && has(pool.status.succeeded) && ',
      resources.pool.status.succeeded,
      ' > 0'
    ),
    nodeEndpoint: Cel.template(
      'http://%s.%s.svc.cluster.local:6420',
      resources.api.metadata.name,
      resources.api.metadata.namespace
    ),
  })
);

/**
 * Self-hosted Rivet engine as a KRO `ResourceGraphDefinition` backed by S3
 * primary object storage authenticated via workload identity (zero static keys).
 *
 * @see docs/api/rivet/index.md
 */
export const rivetControlPlaneS3: TypedResourceGraph<
  RivetControlPlaneS3Config,
  RivetControlPlaneStatusOutput
> = toResourceGraph(
  {
    name: 'rivet-control-plane-s3',
    apiVersion: 'v1alpha1',
    kind: 'RivetControlPlaneS3',
    spec: RivetControlPlaneS3Spec,
    status: RivetControlPlaneStatus,
  },
  (schema) => {
    const engineAccount = serviceAccount({
      id: 'serviceAccount',
      apiVersion: 'v1',
      kind: 'ServiceAccount',
      metadata: {
        name: schema.spec.serviceAccountName,
        namespace: schema.spec.namespace,
        labels: {
          'app.kubernetes.io/name': schema.spec.name,
          'app.kubernetes.io/part-of': 'rivet',
        },
      },
    });
    const base = createRivetControlPlaneRgdResources(
      schema.spec,
      [
        { name: 'RIVET__OBJECT_STORAGE__PRIMARY__S3__BUCKET', value: schema.spec.s3Bucket },
        { name: 'RIVET__OBJECT_STORAGE__PRIMARY__S3__REGION', value: schema.spec.s3Region },
        { name: 'RIVET__OBJECT_STORAGE__PRIMARY__S3__PREFIX', value: schema.spec.s3Prefix },
        {
          name: 'RIVET__STORAGE__COLD_STORE__DISK_CACHE_BYTES',
          value: schema.spec.coldStoreDiskCacheBytes as unknown as string,
        },
        ...RIVET_S3_COLD_STORE_DEFAULTS,
      ],
      { name: schema.spec.serviceAccountName, handle: engineAccount }
    );
    return { serviceAccount: engineAccount, ...base };
  },
  (_schema, resources) => ({
    ready: Cel.expr<boolean>(
      resources.engines.status.readyReplicas,
      ' == ',
      resources.engines.spec.replicas,
      ' && has(pool.status.succeeded) && ',
      resources.pool.status.succeeded,
      ' > 0'
    ),
    nodeEndpoint: Cel.template(
      'http://%s.%s.svc.cluster.local:6420',
      resources.api.metadata.name,
      resources.api.metadata.namespace
    ),
  })
);

/**
 * Admin-token Secret resource graph for direct-mode deployment outside the RGD,
 * keeping secret material out of KRO custom resources.
 *
 * @see docs/api/rivet/index.md
 */
export const rivetControlPlaneAdminToken: TypedResourceGraph<
  RivetControlPlaneAdminTokenConfig,
  RivetControlPlaneAdminTokenStatusOutput
> = toResourceGraph(
  {
    name: 'rivet-control-plane-admin-token',
    apiVersion: 'v1alpha1',
    kind: 'RivetControlPlaneAdminToken',
    spec: RivetControlPlaneAdminTokenSpec,
    status: RivetControlPlaneAdminTokenStatus,
  },
  (schema) => {
    const adminToken = secret({
      id: 'adminToken',
      apiVersion: 'v1',
      kind: 'Secret',
      metadata: {
        name: Cel.template('%s-token', schema.spec.name) as unknown as string,
        namespace: schema.spec.namespace,
        labels: {
          'app.kubernetes.io/name': schema.spec.name,
          'app.kubernetes.io/part-of': 'rivet',
        },
      },
      type: 'Opaque',
      stringData: { token: schema.spec.token },
    });
    return { adminToken };
  },
  (_schema, resources) => ({ secretName: resources.adminToken.metadata.name })
);

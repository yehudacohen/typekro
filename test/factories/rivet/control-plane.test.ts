import { describe, expect, it } from 'bun:test';
import { ValidationError } from '../../../src/core/errors.js';
import {
  buildRivetPartitionProvisionArgs,
  createRivetControlPlaneResources,
  RIVET_API_PORT,
  RIVET_DEFAULT_BALANCING_MISSING_WORKER_MS,
  RIVET_DEFAULT_BALANCING_PARTITIONS_PER_CORE,
  RIVET_DEFAULT_COLD_STORE_DISK_CACHE_BYTES,
  RIVET_DEFAULT_ENGINE_IMAGE,
  RIVET_DEFAULT_INITIAL_PARTITIONS,
  RIVET_DEFAULT_LOG_SHARD_MAX_DISK_BYTES,
  RIVET_DEFAULT_LOG_SHARD_MAX_RETAINED_PAYLOAD_BYTES,
  RIVET_DEFAULT_PRIORITY_CLASS_NAME,
  RIVET_DEFAULT_PRIORITY_CLASS_VALUE,
  RIVET_DEFAULT_TERMINATION_GRACE_PERIOD_SECONDS,
  RIVET_LOG_DIRECTORY,
  RIVET_LOG_VOLUME_NAME,
  RIVET_NODE_CONNECT_ADMISSION_DEFAULTS,
  RIVET_PEER_PORT,
  RIVET_S3_COLD_STORE_DEFAULTS,
  RIVET_STARTUP_ORPHAN_GUARD_SCRIPT,
  RIVET_STORAGE_OVERLOAD_RETRY,
  RIVET_STORAGE_RETENTION_DEFAULTS,
  rivetControlPlane,
  rivetControlPlaneAdminToken,
  rivetControlPlaneS3,
  rivetS3ColdStoreDiskCacheBytes,
  rivetStorageDiskBudgets,
} from '../../../src/factories/rivet/index.js';

describe('typekro/rivet control plane', () => {
  it('pins the default Rivet engine image to 3.1.3 by multi-arch digest and neutral defaults', () => {
    expect(RIVET_DEFAULT_ENGINE_IMAGE).toBe(
      'docker.io/rivetdev/engine:3.1.3@sha256:b8c5a9baa498978777835076bd22121b9242995ccebc8cdac0cc10d7802a56a0'
    );
    expect(RIVET_DEFAULT_PRIORITY_CLASS_NAME).toBe('rivet-platform-stateful');
    expect(RIVET_DEFAULT_PRIORITY_CLASS_VALUE).toBeGreaterThan(0);
    expect(RIVET_DEFAULT_PRIORITY_CLASS_VALUE).toBeLessThan(2_000_000_000);
    expect(RIVET_API_PORT).toBe(6420);
    expect(RIVET_PEER_PORT).toBe(6421);
    expect(RIVET_DEFAULT_TERMINATION_GRACE_PERIOD_SECONDS).toBe(660);
    expect(RIVET_DEFAULT_BALANCING_MISSING_WORKER_MS).toBe(600_000);
    expect(RIVET_DEFAULT_INITIAL_PARTITIONS).toBe(8);
    expect(RIVET_DEFAULT_BALANCING_PARTITIONS_PER_CORE).toBe(1);
  });

  it('builds fresh-cluster partition provision CLI args defaulting to 8 partitions and validates worker UUIDs', () => {
    const worker0 = '00000000-0000-4000-8000-000000000001';
    const worker1 = '00000000-0000-4000-8000-000000000002';
    const worker2 = '00000000-0000-4000-8000-000000000003';
    expect(buildRivetPartitionProvisionArgs({ workers: [worker0, worker1, worker2] })).toEqual([
      'storage',
      'partition',
      'provision',
      '--partitions',
      '8',
      '--workers',
      worker0,
      worker1,
      worker2,
    ]);
    expect(
      buildRivetPartitionProvisionArgs({
        partitions: 16,
        concurrency: 8,
        workers: [worker0, worker1],
      })
    ).toEqual([
      'storage',
      'partition',
      'provision',
      '--partitions',
      '16',
      '--concurrency',
      '8',
      '--workers',
      worker0,
      worker1,
    ]);
    expect(() => buildRivetPartitionProvisionArgs({ workers: [] })).toThrow(ValidationError);
    expect(() => buildRivetPartitionProvisionArgs({ workers: ['worker-0'] })).toThrow(
      ValidationError
    );
    expect(() => buildRivetPartitionProvisionArgs({ workers: ['worker-0'] })).toThrow(
      /valid UUID/u
    );
    expect(() => buildRivetPartitionProvisionArgs({ partitions: 0, workers: [worker0] })).toThrow(
      /positive integer/u
    );
  });

  it('scales S3 cold-store local disk cache budgets preserving >= 4 GiB reserve and >= 2 GiB log headroom', () => {
    const MIB = 1024 * 1024;
    const GIB = 1024 * MIB;
    expect(rivetS3ColdStoreDiskCacheBytes('256Mi')).toBeUndefined();
    expect(rivetS3ColdStoreDiskCacheBytes('5Gi')).toBeUndefined();
    expect(rivetS3ColdStoreDiskCacheBytes('6Gi')).toBeUndefined();
    expect(rivetS3ColdStoreDiskCacheBytes('6.25Gi')).toBe(256 * MIB);
    expect(rivetS3ColdStoreDiskCacheBytes('8Gi')).toBe(2 * GIB);
    expect(rivetS3ColdStoreDiskCacheBytes('10Gi')).toBe(4 * GIB);
    expect(rivetS3ColdStoreDiskCacheBytes('20Gi')).toBe(12 * GIB);
    expect(rivetS3ColdStoreDiskCacheBytes('20.5Gi')).toBe(12 * GIB);
    expect(rivetS3ColdStoreDiskCacheBytes('20G')).toBe(12_000_000_000);
    expect(rivetS3ColdStoreDiskCacheBytes('50Gi')).toBe(12 * GIB);
    expect(rivetS3ColdStoreDiskCacheBytes('1Ti')).toBe(12 * GIB);
    expect(rivetS3ColdStoreDiskCacheBytes(String(20 * GIB))).toBe(12 * GIB);
    expect(rivetS3ColdStoreDiskCacheBytes('unparseable')).toBeUndefined();
    expect(rivetS3ColdStoreDiskCacheBytes('')).toBeUndefined();
    expect(rivetS3ColdStoreDiskCacheBytes('0Gi')).toBeUndefined();
    expect(rivetS3ColdStoreDiskCacheBytes('-20Gi')).toBeUndefined();
    expect(rivetS3ColdStoreDiskCacheBytes('20GB')).toBeUndefined();
  });

  it('scales and clamps disk budgets from full Kubernetes storage quantities', () => {
    const MIB = 1024 * 1024;
    const GIB = 1024 * MIB;
    expect(rivetStorageDiskBudgets('5Gi')).toEqual({
      logShardMaxDiskBytes: 512 * MIB,
      logShardMaxRetainedPayloadBytes: RIVET_DEFAULT_LOG_SHARD_MAX_RETAINED_PAYLOAD_BYTES,
      coldStoreDiskCacheBytes: 256 * MIB,
    });
    expect(rivetStorageDiskBudgets('10Gi')).toEqual({
      logShardMaxDiskBytes: GIB,
      logShardMaxRetainedPayloadBytes: 256 * MIB,
      coldStoreDiskCacheBytes: 512 * MIB,
    });
    expect(rivetStorageDiskBudgets('20G')).toEqual({
      logShardMaxDiskBytes: 2_000_000_000,
      logShardMaxRetainedPayloadBytes: 500_000_000,
      coldStoreDiskCacheBytes: 1_000_000_000,
    });
    expect(rivetStorageDiskBudgets('20.5Gi')).toEqual({
      logShardMaxDiskBytes: Math.floor(20.5 * GIB * 0.1),
      logShardMaxRetainedPayloadBytes: 512 * MIB,
      coldStoreDiskCacheBytes: Math.floor(20.5 * GIB * 0.05),
    });
    expect(rivetStorageDiskBudgets('50Gi')).toEqual({
      logShardMaxDiskBytes: 4 * GIB,
      logShardMaxRetainedPayloadBytes: 512 * MIB,
      coldStoreDiskCacheBytes: 2 * GIB,
    });
    expect(rivetStorageDiskBudgets('1Ti')).toEqual({
      logShardMaxDiskBytes: 4 * GIB,
      logShardMaxRetainedPayloadBytes: 512 * MIB,
      coldStoreDiskCacheBytes: 2 * GIB,
    });
    expect(rivetStorageDiskBudgets(String(10 * GIB))).toEqual({
      logShardMaxDiskBytes: GIB,
      logShardMaxRetainedPayloadBytes: 256 * MIB,
      coldStoreDiskCacheBytes: 512 * MIB,
    });
    expect(rivetStorageDiskBudgets('1Gi')).toEqual({
      logShardMaxDiskBytes: 256 * MIB,
      logShardMaxRetainedPayloadBytes: 64 * MIB,
      coldStoreDiskCacheBytes: 128 * MIB,
    });
    expect(rivetStorageDiskBudgets('unparseable')).toEqual({
      logShardMaxDiskBytes: RIVET_DEFAULT_LOG_SHARD_MAX_DISK_BYTES,
      logShardMaxRetainedPayloadBytes: RIVET_DEFAULT_LOG_SHARD_MAX_RETAINED_PAYLOAD_BYTES,
      coldStoreDiskCacheBytes: RIVET_DEFAULT_COLD_STORE_DISK_CACHE_BYTES,
    });
    expect(rivetStorageDiskBudgets('-10Gi')).toEqual({
      logShardMaxDiskBytes: RIVET_DEFAULT_LOG_SHARD_MAX_DISK_BYTES,
      logShardMaxRetainedPayloadBytes: RIVET_DEFAULT_LOG_SHARD_MAX_RETAINED_PAYLOAD_BYTES,
      coldStoreDiskCacheBytes: RIVET_DEFAULT_COLD_STORE_DISK_CACHE_BYTES,
    });
  });

  it('creates single-node file-system control plane resources with bounded disk budgets and isolated configure Job', () => {
    const handles = createRivetControlPlaneResources({
      name: 'rivet',
      namespace: 'platform-rivet',
      diskSize: '5Gi',
      storageClassName: 'gp3',
      namespacePools: [
        { namespace: 'default', pools: ['actors', 'events'] },
        { namespace: 'tenant-a', pools: ['actors', 'events'] },
      ],
      tolerations: [
        { key: 'example.com/capacity', operator: 'Equal', value: 'stable', effect: 'NoSchedule' },
      ],
      nodeSelector: { 'kubernetes.io/os': 'linux', 'example.com/capacity': 'stable' },
      resources: { requests: { cpu: '100m', memory: '256Mi' }, limits: { memory: '1Gi' } },
    });

    expect(handles.serviceAccount).toBeUndefined();
    expect(handles.disruptionBudget).toBeUndefined();
    expect(handles.nodeEndpoint).toBe('http://rivet.platform-rivet.svc.cluster.local:6420');

    expect(handles.api.spec).toMatchObject({
      type: 'ClusterIP',
      trafficDistribution: 'PreferSameZone',
      ports: [{ name: 'api', port: 6420, targetPort: 6420 }],
    });
    expect(handles.peers.metadata.name).toBe('rivet-peers');
    expect(handles.peers.spec).toMatchObject({
      clusterIP: 'None',
      publishNotReadyAddresses: true,
      ports: [{ name: 'peer', port: 6421, targetPort: 6421 }],
    });

    const engineSpec = handles.engines.spec;
    expect(engineSpec.replicas).toBe(1);
    expect(engineSpec.serviceName).toBe('rivet-peers');
    expect(engineSpec.podManagementPolicy).toBe('Parallel');
    expect(engineSpec.template.metadata?.annotations).toEqual({
      'karpenter.sh/do-not-disrupt': 'true',
    });
    expect(engineSpec.template.spec?.terminationGracePeriodSeconds).toBe(660);
    expect(engineSpec.template.spec?.topologySpreadConstraints).toBeUndefined();
    expect(engineSpec.template.spec?.affinity).toBeUndefined();
    expect(engineSpec.volumeClaimTemplates).toMatchObject([
      {
        metadata: { name: RIVET_LOG_VOLUME_NAME },
        spec: {
          accessModes: ['ReadWriteOnce'],
          storageClassName: 'gp3',
          resources: { requests: { storage: '5Gi' } },
        },
      },
    ]);

    const container = engineSpec.template.spec?.containers[0];
    expect(container?.name).toBe('engine');
    expect(container?.image).toBe(RIVET_DEFAULT_ENGINE_IMAGE);
    expect(container?.command).toEqual(['/bin/sh', '-c', RIVET_STARTUP_ORPHAN_GUARD_SCRIPT]);
    expect(container?.volumeMounts).toEqual([
      { name: RIVET_LOG_VOLUME_NAME, mountPath: RIVET_LOG_DIRECTORY },
    ]);
    expect(container?.startupProbe?.httpGet).toEqual({ path: '/health', port: 6420 });
    expect(container?.readinessProbe?.httpGet).toEqual({ path: '/ready', port: 6420 });
    expect(container?.livenessProbe?.httpGet).toEqual({ path: '/health', port: 6420 });

    const env = container?.env ?? [];
    expect(env).toEqual(
      expect.arrayContaining([
        {
          name: 'RIVET__AUTH__ADMIN_TOKEN',
          valueFrom: { secretKeyRef: { name: 'rivet-token', key: 'token' } },
        },
        { name: 'RIVET__STORAGE__LOG_DIRECTORY', value: '/var/lib/rivet' },
        {
          name: 'RIVET__OBJECT_STORAGE__PRIMARY__FILE_SYSTEM__PATH',
          value: '/var/lib/rivet/objects',
        },
        { name: 'RIVET__STORAGE__AUTO_PROVISION_PARTITIONS', value: '1' },
        { name: 'RIVET__STORAGE__BALANCING__ENABLED', value: 'false' },
        { name: 'RIVET__STORAGE__BALANCING__MISSING_WORKER_MS', value: '600000' },
        { name: 'RIVET__STORAGE__LOG_SHARD__MAX_DISK_BYTES', value: String(512 * 1024 * 1024) },
        {
          name: 'RIVET__STORAGE__LOG_SHARD__MAX_RETAINED_PAYLOAD_BYTES',
          value: String(128 * 1024 * 1024),
        },
        { name: 'RIVET__STORAGE__COLD_STORE__DISK_CACHE_BYTES', value: String(256 * 1024 * 1024) },
        ...RIVET_STORAGE_RETENTION_DEFAULTS,
        ...RIVET_STORAGE_OVERLOAD_RETRY,
        ...RIVET_NODE_CONNECT_ADMISSION_DEFAULTS,
        { name: 'RIVET__API_PEER__ADVERTISE_ADDRESS', value: '$(POD_IP):6421' },
        { name: 'RIVET__TELEMETRY__ENABLED', value: 'false' },
      ])
    );

    // NetworkPolicy serializes the Kubernetes wire spelling `from` and isolates port 6421.
    const serializedPolicy = JSON.parse(JSON.stringify(handles.peerIsolation)) as {
      metadata: { name: string; namespace: string };
      spec: {
        podSelector: { matchLabels: Record<string, string> };
        policyTypes: string[];
        ingress: Record<string, unknown>[];
      };
    };
    expect(serializedPolicy.metadata).toMatchObject({
      name: 'rivet-peer',
      namespace: 'platform-rivet',
    });
    expect(serializedPolicy.spec).toEqual({
      podSelector: {
        matchLabels: { 'app.kubernetes.io/name': 'rivet', 'app.kubernetes.io/part-of': 'rivet' },
      },
      policyTypes: ['Ingress'],
      ingress: [
        {
          from: [
            {
              podSelector: {
                matchLabels: {
                  'app.kubernetes.io/name': 'rivet',
                  'app.kubernetes.io/part-of': 'rivet',
                },
              },
            },
          ],
          ports: [{ protocol: 'TCP', port: RIVET_PEER_PORT }],
        },
        { ports: [{ protocol: 'TCP', port: RIVET_API_PORT }] },
      ],
    });

    // Configure Job uses distinct labels so engine selectors never match it and runs off the engine pool.
    const jobName = handles.configure.metadata.name;
    expect(jobName).toMatch(/^rivet-configure-[0-9a-f]{8}$/u);
    const jobPodLabels = handles.configure.spec.template.metadata?.labels ?? {};
    const engineLabels = handles.engines.spec.selector.matchLabels ?? {};
    const matchesEngine = Object.entries(engineLabels).every(
      ([key, value]) => jobPodLabels[key] === value
    );
    expect(matchesEngine).toBe(false);
    expect(handles.configure.spec.template.spec?.tolerations).toBeUndefined();
    expect(handles.configure.spec.template.spec?.nodeSelector).toEqual({
      'kubernetes.io/os': 'linux',
    });
    const jobContainer = handles.configure.spec.template.spec?.containers[0];
    expect(jobContainer?.env).toEqual(
      expect.arrayContaining([
        { name: 'RIVET_ENDPOINT', value: 'http://rivet.platform-rivet.svc.cluster.local:6420' },
        { name: 'RIVET_NAMESPACES', value: 'tenant-a' },
        {
          name: 'RIVET_NAMESPACE_POOLS',
          value: 'default:actors default:events tenant-a:actors tenant-a:events',
        },
        {
          name: 'RIVET_TOKEN',
          valueFrom: { secretKeyRef: { name: 'rivet-token', key: 'token' } },
        },
      ])
    );
  });

  it('rotates configure Job name deterministically on namespacePools, objectStorage, or curlImage changes', () => {
    const base = {
      name: 'rivet',
      namespace: 'platform-rivet',
      namespacePools: [{ namespace: 'default', pools: ['actors', 'events'] }],
    } as const;

    const first = createRivetControlPlaneResources(base);
    const repeat = createRivetControlPlaneResources(base);
    expect(String(first.configure.metadata.name)).toBe(String(repeat.configure.metadata.name));

    const addedTenant = createRivetControlPlaneResources({
      ...base,
      namespacePools: [...base.namespacePools, { namespace: 'tenant-b', pools: ['actors'] }],
    });
    expect(String(addedTenant.configure.metadata.name)).not.toBe(
      String(first.configure.metadata.name)
    );

    const movedToS3 = createRivetControlPlaneResources({
      ...base,
      objectStorage: { kind: 's3', bucket: 'example-rivet', region: 'us-east-1' },
    });
    expect(String(movedToS3.configure.metadata.name)).not.toBe(
      String(first.configure.metadata.name)
    );

    const customCurl = createRivetControlPlaneResources({
      ...base,
      curlImage:
        'curlimages/curl:8.12.0@sha256:0000000000000000000000000000000000000000000000000000000000000000',
    });
    expect(String(customCurl.configure.metadata.name)).not.toBe(
      String(first.configure.metadata.name)
    );
  });

  it('creates HA multi-replica S3 control plane with ServiceAccount, PDB, zone spread, and coalesced S3 cold-store defaults', () => {
    const handles = createRivetControlPlaneResources({
      name: 'rivet',
      namespace: 'platform-rivet',
      replicas: 3,
      diskSize: '20Gi',
      storageClassName: 'gp3',
      objectStorage: {
        kind: 's3',
        bucket: 'example-rivet-bucket',
        region: 'us-east-1',
        prefix: 'rivet/control-plane',
        endpoint: 'https://s3.us-east-1.amazonaws.com',
      },
      serviceAccountAnnotations: {
        'eks.amazonaws.com/role-arn': 'arn:aws:iam::123456789012:role/rivet-object-storage',
      },
      namespacePools: [{ namespace: 'default', pools: ['actors', 'events'] }],
      priorityClassName: RIVET_DEFAULT_PRIORITY_CLASS_NAME,
      preferredAvailabilityZone: 'us-east-1a',
      avoidPostgresPrimary: true,
      podAnnotations: {
        'example.com/owner': 'storage-team',
        'karpenter.sh/do-not-disrupt': 'false',
      },
    });

    expect(handles.serviceAccount).toBeDefined();
    expect(handles.serviceAccount?.metadata).toMatchObject({
      name: 'rivet',
      namespace: 'platform-rivet',
      annotations: {
        'eks.amazonaws.com/role-arn': 'arn:aws:iam::123456789012:role/rivet-object-storage',
      },
    });

    expect(handles.disruptionBudget).toBeDefined();
    expect(handles.disruptionBudget?.spec).toMatchObject({
      maxUnavailable: 1,
      selector: {
        matchLabels: { 'app.kubernetes.io/name': 'rivet', 'app.kubernetes.io/part-of': 'rivet' },
      },
    });

    const podSpec = handles.engines.spec.template.spec;
    expect(podSpec?.serviceAccountName).toBe('rivet');
    expect(podSpec?.priorityClassName).toBe(RIVET_DEFAULT_PRIORITY_CLASS_NAME);
    expect(handles.engines.spec.template.metadata?.annotations).toEqual({
      'karpenter.sh/do-not-disrupt': 'false',
      'example.com/owner': 'storage-team',
    });
    expect(podSpec?.topologySpreadConstraints).toEqual([
      {
        maxSkew: 1,
        topologyKey: 'topology.kubernetes.io/zone',
        whenUnsatisfiable: 'DoNotSchedule',
        labelSelector: {
          matchLabels: { 'app.kubernetes.io/name': 'rivet', 'app.kubernetes.io/part-of': 'rivet' },
        },
      },
    ]);
    expect(
      podSpec?.affinity?.podAntiAffinity?.requiredDuringSchedulingIgnoredDuringExecution
    ).toEqual([
      {
        topologyKey: 'kubernetes.io/hostname',
        labelSelector: {
          matchLabels: {
            'app.kubernetes.io/name': 'rivet',
            'app.kubernetes.io/part-of': 'rivet',
          },
        },
      },
    ]);
    expect(
      podSpec?.affinity?.podAntiAffinity?.preferredDuringSchedulingIgnoredDuringExecution
    ).toHaveLength(1);
    expect(
      podSpec?.affinity?.nodeAffinity?.preferredDuringSchedulingIgnoredDuringExecution
    ).toHaveLength(1);

    const env = podSpec?.containers[0]?.env ?? [];
    const envNames = env.map((entry) => entry.name);
    expect(env).toEqual(
      expect.arrayContaining([
        { name: 'RIVET__OBJECT_STORAGE__PRIMARY__S3__BUCKET', value: 'example-rivet-bucket' },
        { name: 'RIVET__OBJECT_STORAGE__PRIMARY__S3__REGION', value: 'us-east-1' },
        { name: 'RIVET__OBJECT_STORAGE__PRIMARY__S3__PREFIX', value: 'rivet/control-plane' },
        {
          name: 'RIVET__OBJECT_STORAGE__PRIMARY__S3__ENDPOINT',
          value: 'https://s3.us-east-1.amazonaws.com',
        },
        { name: 'RIVET__STORAGE__BALANCING__ENABLED', value: 'true' },
        { name: 'RIVET__STORAGE__BALANCING__MISSING_WORKER_MS', value: '600000' },
        { name: 'RIVET__STORAGE__BALANCING__PARTITIONS_PER_CORE', value: '1' },
        {
          name: 'RIVET__STORAGE__COLD_STORE__DISK_CACHE_BYTES',
          value: String(12 * 1024 * 1024 * 1024),
        },
        { name: 'RIVET__STORAGE__WRITE_TO_COLD_AFTER_MS', value: '300000' },
        { name: 'RIVET__STORAGE__MEMTABLE_FLUSH_THROTTLE_MS', value: '30000' },
        { name: 'RIVET__STORAGE__COLD_STORE__L0_MAX_SSTS', value: '24' },
        { name: 'RIVET__STORAGE__COLD_STORE__DISK_CACHE_ON_FLUSH', value: 'true' },
        { name: 'RIVET__STORAGE__COLD_STORE__DISK_CACHE_ON_COMPACTION', value: 'true' },
        { name: 'RIVET__STORAGE__MANIFEST_REFRESH_MS', value: '60000' },
        ...RIVET_S3_COLD_STORE_DEFAULTS,
      ])
    );
    const writeToColdAfterMs = Number(
      RIVET_S3_COLD_STORE_DEFAULTS.find(
        (entry) => entry.name === 'RIVET__STORAGE__WRITE_TO_COLD_AFTER_MS'
      )?.value
    );
    const memtableFlushThrottleMs = Number(
      RIVET_S3_COLD_STORE_DEFAULTS.find(
        (entry) => entry.name === 'RIVET__STORAGE__MEMTABLE_FLUSH_THROTTLE_MS'
      )?.value
    );
    // Rivet validates that write_to_cold_after_ms + 10% jitter stays strictly below
    // storage.stop_timeout_ms (default 480000 ms), and stop-readiness tiering flushes
    // at most 1,024 records per throttle window so multiple batches must fit well inside
    // the 480 s stop timeout.
    expect(writeToColdAfterMs * 1.1).toBeLessThan(480_000);
    expect(memtableFlushThrottleMs).toBeLessThanOrEqual(60_000);
    expect(memtableFlushThrottleMs * 8).toBeLessThan(480_000);
    expect(envNames).not.toContain('RIVET__OBJECT_STORAGE__PRIMARY__FILE_SYSTEM__PATH');
    expect(envNames).not.toContain('RIVET__STORAGE__AUTO_PROVISION_PARTITIONS');
    expect(envNames).not.toContain('RIVET__STORAGE__LOG_SHARD__MAX_DISK_BYTES');
    expect(envNames.some((name) => /ACCESS_KEY|SECRET/u.test(name))).toBe(false);
  });

  it('omits coldStoreDiskCacheBytes on small S3 PVCs so Rivet auto-sizes safely, while honoring explicit overrides', () => {
    const smallS3 = createRivetControlPlaneResources({
      name: 'rivet',
      namespace: 'platform-rivet',
      replicas: 3,
      diskSize: '5Gi',
      objectStorage: { kind: 's3', bucket: 'example-rivet', region: 'us-east-1' },
      namespacePools: [{ namespace: 'default', pools: ['actors'] }],
    });
    const smallEnvNames = (smallS3.engines.spec.template.spec?.containers[0]?.env ?? []).map(
      (entry) => entry.name
    );
    expect(smallEnvNames).not.toContain('RIVET__STORAGE__COLD_STORE__DISK_CACHE_BYTES');

    const handles = createRivetControlPlaneResources({
      name: 'rivet',
      namespace: 'platform-rivet',
      replicas: 3,
      diskSize: '20Gi',
      missingWorkerMs: 900_000,
      partitionsPerCore: 2,
      coldStoreDiskCacheBytes: 1024 * 1024 * 1024,
      objectStorage: { kind: 's3', bucket: 'example-rivet', region: 'us-east-1' },
      namespacePools: [{ namespace: 'default', pools: ['actors'] }],
    });
    const env = handles.engines.spec.template.spec?.containers[0]?.env ?? [];
    expect(env).toEqual(
      expect.arrayContaining([
        { name: 'RIVET__STORAGE__BALANCING__MISSING_WORKER_MS', value: '900000' },
        { name: 'RIVET__STORAGE__BALANCING__PARTITIONS_PER_CORE', value: '2' },
        { name: 'RIVET__STORAGE__COLD_STORE__DISK_CACHE_BYTES', value: String(1024 * 1024 * 1024) },
      ])
    );
    expect(
      env.filter((entry) => entry.name === 'RIVET__STORAGE__BALANCING__PARTITIONS_PER_CORE')
    ).toHaveLength(1);
  });

  it('supports custom spreadTopologyKey and createServiceAccount: false', () => {
    const handles = createRivetControlPlaneResources({
      name: 'rivet',
      namespace: 'platform-rivet',
      replicas: 3,
      objectStorage: { kind: 's3', bucket: 'example-rivet', region: 'us-east-1' },
      serviceAccountName: 'precreated-rivet-sa',
      createServiceAccount: false,
      spreadTopologyKey: 'karpenter.sh/nodepool',
      namespacePools: [{ namespace: 'default', pools: ['actors'] }],
    });

    expect(handles.serviceAccount).toBeUndefined();
    expect(handles.engines.spec.template.spec?.serviceAccountName).toBe('precreated-rivet-sa');
    expect(handles.engines.spec.template.spec?.topologySpreadConstraints).toEqual([]);
    expect(
      handles.engines.spec.template.spec?.affinity?.podAntiAffinity
        ?.requiredDuringSchedulingIgnoredDuringExecution
    ).toEqual([
      {
        topologyKey: 'karpenter.sh/nodepool',
        labelSelector: {
          matchLabels: { 'app.kubernetes.io/name': 'rivet', 'app.kubernetes.io/part-of': 'rivet' },
        },
      },
    ]);
  });

  it('rejects invalid configurations, multi-replica file-system storage, and static AWS credentials', () => {
    const base = {
      name: 'rivet',
      namespace: 'platform-rivet',
      namespacePools: [{ namespace: 'default', pools: ['actors'] }],
    } as const;

    expect(() => createRivetControlPlaneResources({ ...base, replicas: 3 })).toThrow(
      /needs shared S3 object storage; file-system object storage is single-instance only/u
    );
    expect(() =>
      createRivetControlPlaneResources({
        ...base,
        replicas: 2,
        objectStorage: { kind: 'file-system' },
      })
    ).toThrow(ValidationError);

    expect(() =>
      createRivetControlPlaneResources({
        ...base,
        objectStorage: Object.assign(
          { kind: 's3' as const, bucket: 'example-bucket', region: 'us-east-1' },
          { accessKeyId: 'AKIAIOSFODNN7EXAMPLE' }
        ),
      })
    ).toThrow(/forbids static credential field/u);

    expect(() =>
      createRivetControlPlaneResources({
        ...base,
        objectStorage: { kind: 's3', bucket: 'INVALID_BUCKET', region: 'us-east-1' },
      })
    ).toThrow(/valid S3 bucket name/u);

    expect(() =>
      createRivetControlPlaneResources({
        ...base,
        objectStorage: { kind: 's3', bucket: '192.168.1.1', region: 'us-east-1' },
      })
    ).toThrow(/valid S3 bucket name/u);

    expect(() =>
      createRivetControlPlaneResources({
        ...base,
        objectStorage: {
          kind: 's3',
          bucket: 'example-bucket',
          region: 'us-east-1',
          prefix: '../escape',
        },
      })
    ).toThrow(/relative key prefix/u);

    expect(() =>
      createRivetControlPlaneResources({
        ...base,
        objectStorage: {
          kind: 's3',
          bucket: 'example-bucket',
          region: 'us-east-1',
          endpoint: 'https://user:pass@s3.example.test',
        },
      })
    ).toThrow(/without embedded credentials/u);

    expect(() =>
      createRivetControlPlaneResources({
        ...base,
        objectStorage: { kind: 'file-system', path: '/var/lib/../etc' },
      })
    ).toThrow(/absolute path without traversal/u);

    expect(() =>
      createRivetControlPlaneResources({
        ...base,
        serviceAccountName: 'rivet',
        serviceAccountAnnotations: { 'example.com/key': 'AKIAIOSFODNN7EXAMPLE' },
      })
    ).toThrow(/must not contain static AWS credentials/u);

    expect(() =>
      createRivetControlPlaneResources({
        ...base,
        name: 'a'.repeat(33),
      })
    ).toThrow(/at most 32 characters/u);

    expect(() =>
      createRivetControlPlaneResources({
        ...base,
        terminationGracePeriodSeconds: 10,
      })
    ).toThrow(/terminationGracePeriodSeconds/u);

    expect(() =>
      createRivetControlPlaneResources({
        ...base,
        missingWorkerMs: 0,
      })
    ).toThrow(/missingWorkerMs/u);

    expect(() =>
      createRivetControlPlaneResources({
        ...base,
        partitionsPerCore: 0,
      })
    ).toThrow(/partitionsPerCore/u);

    expect(() =>
      createRivetControlPlaneResources({
        ...base,
        namespacePools: [],
      })
    ).toThrow(/at least one namespacePools entry/u);
  });

  it('renders KRO ResourceGraphDefinitions for file-system, S3, and admin-token graphs', () => {
    const fsYaml = rivetControlPlane.toYaml();
    expect(fsYaml).toContain('kind: ResourceGraphDefinition');
    expect(fsYaml).toContain('name: rivet-control-plane');
    expect(fsYaml).toContain(`port: ${RIVET_API_PORT}`);
    expect(fsYaml).toContain(`port: ${RIVET_PEER_PORT}`);
    expect(fsYaml).toContain('publishNotReadyAddresses: true');
    expect(fsYaml).toContain(
      `terminationGracePeriodSeconds: ${RIVET_DEFAULT_TERMINATION_GRACE_PERIOD_SECONDS}`
    );
    expect(fsYaml).toContain('RIVET__STORAGE__AUTO_PROVISION_PARTITIONS');
    expect(fsYaml).toContain('RIVET__STORAGE__BALANCING__ENABLED');
    expect(fsYaml).toContain('RIVET__STORAGE__BALANCING__MISSING_WORKER_MS');
    expect(fsYaml).toContain(`value: '${RIVET_DEFAULT_BALANCING_MISSING_WORKER_MS}'`);
    expect(fsYaml).toContain(`value: '${RIVET_DEFAULT_LOG_SHARD_MAX_DISK_BYTES}'`);
    expect(fsYaml).toContain(`value: '${RIVET_DEFAULT_COLD_STORE_DISK_CACHE_BYTES}'`);
    expect(fsYaml).toContain('rivet-startup-orphan-guard');

    const s3Yaml = rivetControlPlaneS3.toYaml();
    expect(s3Yaml).toContain('kind: ResourceGraphDefinition');
    expect(s3Yaml).toContain('name: rivet-control-plane-s3');
    expect(s3Yaml).toContain('kind: ServiceAccount');
    expect(s3Yaml).toContain('serviceAccountName: ${schema.spec.serviceAccountName}');
    expect(s3Yaml).toContain('RIVET__OBJECT_STORAGE__PRIMARY__S3__BUCKET');
    expect(s3Yaml).toContain('RIVET__OBJECT_STORAGE__PRIMARY__S3__REGION');
    expect(s3Yaml).toContain('RIVET__OBJECT_STORAGE__PRIMARY__S3__PREFIX');
    expect(s3Yaml).toContain('RIVET__STORAGE__BALANCING__MISSING_WORKER_MS');
    expect(s3Yaml).toContain('coldStoreDiskCacheBytes:');
    expect(s3Yaml).toContain(
      '${has(schema.spec.coldStoreDiskCacheBytes) ? schema.spec.coldStoreDiskCacheBytes : omit()}'
    );
    expect(s3Yaml).not.toContain(`value: '${RIVET_DEFAULT_COLD_STORE_DISK_CACHE_BYTES}'`);
    expect(s3Yaml).not.toContain('RIVET__STORAGE__LOG_SHARD__MAX_DISK_BYTES');
    expect(s3Yaml).not.toContain(
      "name: RIVET__STORAGE__COLD_STORE__DISK_CACHE_ON_COMPACTION\n                    value: 'false'"
    );
    for (const entry of RIVET_S3_COLD_STORE_DEFAULTS) {
      expect(s3Yaml).toContain(entry.name);
    }
    expect(s3Yaml).not.toContain('RIVET__OBJECT_STORAGE__PRIMARY__FILE_SYSTEM__PATH');
    expect(s3Yaml).not.toContain('ACCESS_KEY_ID');
    expect(s3Yaml).not.toContain('SECRET_ACCESS_KEY');
    expect(s3Yaml).toContain('rivet-startup-orphan-guard');

    const tokenYaml = rivetControlPlaneAdminToken.toYaml();
    expect(tokenYaml).toContain('kind: ResourceGraphDefinition');
    expect(tokenYaml).toContain('name: rivet-control-plane-admin-token');
    expect(tokenYaml).toContain('kind: Secret');
    expect(tokenYaml).toContain('type: Opaque');
  });
});

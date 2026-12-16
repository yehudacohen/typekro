/**
 * CloudNativePG (CNPG) Integration for TypeKro
 *
 * Provides type-safe factories for managing PostgreSQL clusters on Kubernetes
 * using the CloudNativePG operator.
 *
 * ## Resources
 * - `cluster()` — PostgreSQL cluster (primary + replicas)
 * - `database()` — Declarative PostgreSQL database (`postgresql.cnpg.io/v1` `Database`)
 * - `backup()` — On-demand backup
 * - `scheduledBackup()` — Cron-based automated backups
 * - `pooler()` — PgBouncer connection pooling
 * - `cnpgHelmRepository()` — Helm chart repository
 * - `cnpgHelmRelease()` — Operator installation via Helm
 * - `objectStore()` — Barman Cloud plugin `ObjectStore` for S3, workload identity only
 * - `barmanCloudPluginHelmRelease()` — Barman Cloud plugin installation via Helm
 *
 * ## Barman Cloud plugin wiring
 * - `barmanCloudPlugin()` — a `Cluster`'s `spec.plugins` entry for WAL archiving and backups
 * - `barmanCloudBackupMethod()` — `method: plugin` for a `Backup` or `ScheduledBackup`
 * - `barmanCloudRecovery()` — `bootstrap.recovery` and `externalClusters` to restore a cluster
 *
 * ## Compositions
 * - `cnpgBootstrap` — Complete operator deployment (namespace + Helm repo + release)
 * - `barmanCloudPluginBootstrap` — Barman Cloud plugin, pinned chart, in the operator namespace
 * - `cnpgS3BackedCluster` — `ObjectStore` + `Cluster` archiving to it + `ScheduledBackup`
 *
 * @example
 * ```typescript
 * import { cnpgBootstrap, cluster, scheduledBackup } from 'typekro/cnpg';
 *
 * // Install the operator
 * const operatorFactory = cnpgBootstrap.factory('kro', { namespace: 'typekro-system' });
 * await operatorFactory.deploy({ name: 'cnpg', namespace: 'cnpg-system' });
 *
 * // Create a PostgreSQL cluster
 * const db = cluster({
 *   name: 'my-db',
 *   namespace: 'default',
 *   spec: { instances: 3, storage: { size: '50Gi' } },
 *   id: 'myDatabase',
 * });
 * ```
 *
 * @see https://cloudnative-pg.io/documentation/
 * @module
 */
export * from './compositions/index.js';
export * from './constants.js';
export * from './resources/index.js';
export * from './types.js';
export * from './utils/index.js';

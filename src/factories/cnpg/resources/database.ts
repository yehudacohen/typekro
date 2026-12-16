/**
 * CloudNativePG Database Factory
 *
 * Creates a CNPG `Database` (`postgresql.cnpg.io/v1`) resource for declarative
 * PostgreSQL database, extension, and schema management.
 */

import { registerPortableReadinessEvaluator } from '../../../core/readiness/index.js';
import type { Composable, Enhanced, ResourceStatus } from '../../../core/types/index.js';
import { createResource } from '../../shared.js';
import type { DatabaseConfig, DatabaseSpec, DatabaseStatus } from '../types.js';

/**
 * Readiness evaluator for CloudNativePG `Database` resources.
 *
 * Ready once `status.applied === true` for the current generation (when
 * `status.observedGeneration` is present alongside `metadata.generation`).
 */
export function databaseReadinessEvaluator(liveResource: unknown): ResourceStatus {
  const resource = liveResource as
    | {
        metadata?: { generation?: unknown };
        status?: DatabaseStatus;
      }
    | null
    | undefined;
  const status = resource?.status;

  if (!status) {
    return {
      ready: false,
      reason: 'StatusMissing',
      message: 'Database status not available yet',
    };
  }

  const generation =
    typeof resource?.metadata?.generation === 'number' &&
    Number.isFinite(resource.metadata.generation)
      ? resource.metadata.generation
      : undefined;
  const observedGeneration =
    typeof status.observedGeneration === 'number' && Number.isFinite(status.observedGeneration)
      ? status.observedGeneration
      : undefined;

  if (
    generation !== undefined &&
    observedGeneration !== undefined &&
    observedGeneration < generation
  ) {
    return {
      ready: false,
      reason: 'ObservedGenerationStale',
      message: `Database observed generation ${observedGeneration} is behind desired generation ${generation}`,
    };
  }

  if (status.applied === true) {
    return {
      ready: true,
      reason: 'Applied',
      message: status.message || 'Database specification applied',
    };
  }

  return {
    ready: false,
    reason: 'NotApplied',
    message: status.message || 'Database specification has not been applied yet',
  };
}

registerPortableReadinessEvaluator(
  'typekro.readiness.cnpg.database',
  '1',
  databaseReadinessEvaluator
);

/**
 * Create a CloudNativePG `Database` (`postgresql.cnpg.io/v1`) resource.
 *
 * @param config - Database configuration following `postgresql.cnpg.io/v1` API
 * @returns Enhanced Database resource with readiness evaluation
 *
 * @example
 * ```typescript
 * const appDb = database({
 *   name: 'app-db',
 *   namespace: 'databases',
 *   spec: {
 *     name: 'app',
 *     owner: 'app',
 *     cluster: { name: 'my-database' },
 *     ensure: 'present',
 *     databaseReclaimPolicy: 'retain',
 *   },
 *   id: 'appDatabase',
 * });
 * ```
 */
export function database(
  config: Composable<DatabaseConfig>
): Enhanced<DatabaseSpec, DatabaseStatus> {
  return createResource(
    {
      apiVersion: 'postgresql.cnpg.io/v1',
      kind: 'Database',
      metadata: {
        name: config.name,
        ...(config.namespace && { namespace: config.namespace }),
      },
      spec: config.spec,
      ...(config.id && { id: config.id }),
    },
    { scope: 'namespaced' }
  ).withReadinessEvaluator(databaseReadinessEvaluator) as Enhanced<DatabaseSpec, DatabaseStatus>;
}

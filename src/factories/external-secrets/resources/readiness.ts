// Readiness for ESO resources: SecretStore, ClusterSecretStore, ExternalSecret, and PushSecret.

import {
  createConditionBasedReadinessEvaluator,
  registerPortableReadinessEvaluator,
} from '../../../core/readiness/index.js';
import type { ReadinessEvaluator, ResourceStatus } from '../../../core/types/index.js';

interface ExternalSecretsLiveResource {
  readonly metadata?: {
    readonly generation?: unknown;
  };
  readonly status?: {
    readonly syncedResourceVersion?: unknown;
    readonly conditions?: readonly {
      readonly type?: unknown;
      readonly status?: unknown;
      readonly reason?: unknown;
      readonly message?: unknown;
    }[];
  };
}

function stringValue(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value : undefined;
}

function evaluateExternalSecretSynced(liveResource: unknown): ResourceStatus {
  const resource = liveResource as ExternalSecretsLiveResource | null | undefined;
  const conditions = Array.isArray(resource?.status?.conditions) ? resource.status.conditions : [];
  const ready = conditions.find((condition) => condition.type === 'Ready');
  const generation =
    typeof resource?.metadata?.generation === 'number' &&
    Number.isFinite(resource.metadata.generation)
      ? resource.metadata.generation
      : undefined;
  // External Secrets publishes no observedGeneration. It records the spec it
  // last synced as `syncedResourceVersion: "<generation>-<metadata hash>"`.
  const synced = stringValue(resource?.status?.syncedResourceVersion);
  const syncedGeneration = synced ? Number(/^(\d+)-/u.exec(synced)?.[1]) : Number.NaN;
  const current =
    generation === undefined ||
    (Number.isSafeInteger(syncedGeneration) && syncedGeneration >= generation);

  if (!current) {
    return {
      ready: false,
      reason: 'SyncedGenerationStale',
      message: `Synced resource version ${synced ?? 'none'} predates generation ${generation}.`,
    };
  }

  const isReady = ready?.status === 'True';
  return {
    ready: isReady,
    reason: stringValue(ready?.reason) ?? (isReady ? 'Ready' : 'ReadyConditionMissing'),
    message:
      stringValue(ready?.message) ??
      (isReady ? 'ExternalSecret is synced.' : 'The controller has not reported Ready=True.'),
  };
}

function evaluateExternalSecretSyncAttempted(liveResource: unknown): ResourceStatus {
  const resource = liveResource as ExternalSecretsLiveResource | null | undefined;
  const conditions = Array.isArray(resource?.status?.conditions) ? resource.status.conditions : [];
  const ready = conditions.find((condition) => condition.type === 'Ready');
  const attempted = ready?.status === 'True' || ready?.status === 'False';
  return {
    ready: attempted,
    reason: stringValue(ready?.reason) ?? 'SyncNotAttempted',
    message:
      stringValue(ready?.message) ??
      'The controller has not yet reported the outcome of its first sync.',
  };
}

/** A store is Ready once ESO validated it against the provider (reason `Valid`). */
export const secretStoreReadinessEvaluator: ReadinessEvaluator<unknown> =
  registerPortableReadinessEvaluator(
    'typekro.readiness.external-secrets.secret-store',
    '1',
    createConditionBasedReadinessEvaluator({ kind: 'SecretStore' })
  );

export const clusterSecretStoreReadinessEvaluator: ReadinessEvaluator<unknown> =
  registerPortableReadinessEvaluator(
    'typekro.readiness.external-secrets.cluster-secret-store',
    '1',
    createConditionBasedReadinessEvaluator({ kind: 'ClusterSecretStore' })
  );

/**
 * Ready once ESO has synced the current ExternalSecret spec into its target
 * Secret (`Ready=True` and, when `metadata.generation` is present,
 * `status.syncedResourceVersion` generation `>= metadata.generation`).
 */
export const externalSecretReadinessEvaluator: ReadinessEvaluator<unknown> =
  registerPortableReadinessEvaluator(
    'typekro.readiness.external-secrets.external-secret',
    '1',
    evaluateExternalSecretSynced
  );

/**
 * Portable evaluator requiring `Ready=True` and a current
 * `status.syncedResourceVersion` generation for an `ExternalSecret`.
 */
export const externalSecretSyncedReadinessEvaluator: ReadinessEvaluator<unknown> =
  externalSecretReadinessEvaluator;

/**
 * Ready once ESO has reported the outcome of its first sync (`Ready=True` or
 * `Ready=False`). Useful for optional restores whose remote value may not exist
 * yet without blocking downstream resources.
 */
export const externalSecretSyncAttemptedReadinessEvaluator: ReadinessEvaluator<unknown> =
  registerPortableReadinessEvaluator(
    'typekro.readiness.external-secrets.sync-attempted',
    '1',
    evaluateExternalSecretSyncAttempted
  );

/** A PushSecret is Ready once ESO reports `Ready=True` (reason `Synced`). */
export const pushSecretReadinessEvaluator: ReadinessEvaluator<unknown> =
  registerPortableReadinessEvaluator(
    'typekro.readiness.external-secrets.push-secret',
    '1',
    createConditionBasedReadinessEvaluator({ kind: 'PushSecret' })
  );

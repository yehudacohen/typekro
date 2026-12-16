// metrics-server Helm resources: Flux HelmRepository and HelmRelease.

import { DEFAULT_FLUX_NAMESPACE } from '../../../core/config/defaults.js';
import type { Composable, Enhanced, ReadinessEvaluator } from '../../../core/types/index.js';
import {
  createHelmRepositoryReadinessEvaluator,
  type HelmRepositorySpec,
  type HelmRepositoryStatus,
} from '../../helm/helm-repository.js';
import { helmReleaseLifecycle } from '../../helm/lifecycle.js';
import { createLabeledHelmReleaseEvaluator } from '../../helm/readiness-evaluators.js';
import type { HelmReleaseSpec, HelmReleaseStatus } from '../../helm/types.js';
import { createResource } from '../../shared.js';
import {
  DEFAULT_METRICS_SERVER_CHART_VERSION,
  DEFAULT_METRICS_SERVER_NAMESPACE,
  DEFAULT_METRICS_SERVER_REPOSITORY_NAME,
  DEFAULT_METRICS_SERVER_REPOSITORY_URL,
  METRICS_SERVER_CHART_NAME,
} from '../constants.js';
import type {
  MetricsServerHelmReleaseConfig,
  MetricsServerHelmRepositoryConfig,
} from '../types.js';

const repositoryReadinessEvaluator = createHelmRepositoryReadinessEvaluator('metrics-server');

/** Readiness of the metrics-server `HelmRelease`, from its Flux conditions. */
export const metricsServerHelmReleaseReadinessEvaluator: ReadinessEvaluator<unknown> =
  createLabeledHelmReleaseEvaluator('metrics-server');

/**
 * Create the Flux `HelmRepository` for the official metrics-server chart repository.
 */
export function metricsServerHelmRepository(
  config: Composable<MetricsServerHelmRepositoryConfig> = {}
): Enhanced<HelmRepositorySpec, HelmRepositoryStatus> {
  return createResource<HelmRepositorySpec, HelmRepositoryStatus>({
    ...(config.id ? { id: config.id } : {}),
    apiVersion: 'source.toolkit.fluxcd.io/v1',
    kind: 'HelmRepository',
    metadata: {
      name: config.name ?? DEFAULT_METRICS_SERVER_REPOSITORY_NAME,
      namespace: config.namespace ?? DEFAULT_FLUX_NAMESPACE,
    },
    spec: {
      url: config.url ?? DEFAULT_METRICS_SERVER_REPOSITORY_URL,
      interval: config.interval ?? '1h',
    },
  }).withReadinessEvaluator(repositoryReadinessEvaluator);
}

/**
 * Create the Flux `HelmRelease` installing Kubernetes `metrics-server`.
 */
export function metricsServerHelmRelease(
  config: Composable<MetricsServerHelmReleaseConfig>
): Enhanced<HelmReleaseSpec, HelmReleaseStatus> {
  const namespace = config.namespace ?? DEFAULT_FLUX_NAMESPACE;
  return createResource<HelmReleaseSpec, HelmReleaseStatus>({
    ...(config.id ? { id: config.id } : {}),
    apiVersion: 'helm.toolkit.fluxcd.io/v2',
    kind: 'HelmRelease',
    metadata: { name: config.name, namespace },
    spec: {
      interval: config.interval ?? '10m',
      chart: {
        spec: {
          chart: METRICS_SERVER_CHART_NAME,
          version: config.version ?? DEFAULT_METRICS_SERVER_CHART_VERSION,
          sourceRef: {
            kind: 'HelmRepository' as const,
            name: config.repositoryName ?? DEFAULT_METRICS_SERVER_REPOSITORY_NAME,
            namespace: config.repositoryNamespace ?? namespace,
          },
        },
      },
      targetNamespace: config.targetNamespace ?? DEFAULT_METRICS_SERVER_NAMESPACE,
      releaseName: config.name,
      ...helmReleaseLifecycle(config, {
        install: {
          timeout: '5m',
          remediation: { retries: 3 },
          createNamespace: true,
        },
        upgrade: {
          timeout: '5m',
          remediation: { retries: 3, remediateLastFailure: true, strategy: 'rollback' },
        },
      }),
      ...(config.values ? { values: config.values } : {}),
    },
  }).withReadinessEvaluator(metricsServerHelmReleaseReadinessEvaluator);
}

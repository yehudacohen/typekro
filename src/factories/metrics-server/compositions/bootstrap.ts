// `metricsServerBootstrap`: installs Kubernetes metrics-server through Flux.

import { kubernetesComposition } from '../../../core/composition/imperative.js';
import { DEFAULT_FLUX_NAMESPACE } from '../../../core/config/defaults.js';
import { Cel } from '../../../core/references/cel.js';
import { singleton } from '../../../core/singleton/singleton.js';
import type { CallableComposition } from '../../../core/types/deployment.js';
import { helmReleaseConditionSummary } from '../../helm/status.js';
import {
  DEFAULT_METRICS_SERVER_CHART_VERSION,
  DEFAULT_METRICS_SERVER_NAMESPACE,
  DEFAULT_METRICS_SERVER_REPOSITORY_NAME,
  DEFAULT_METRICS_SERVER_REPOSITORY_URL,
} from '../constants.js';
import { metricsServerHelmRelease } from '../resources/helm.js';
import {
  type MetricsServerBootstrapConfig,
  MetricsServerBootstrapConfigSchema,
  type MetricsServerBootstrapOptions,
  type MetricsServerBootstrapStatus,
  MetricsServerBootstrapStatusSchema,
} from '../types.js';
import {
  assertMetricsServerBuildTimeValues,
  mapMetricsServerConfigToHelmValues,
} from '../utils/helm-values-mapper.js';
import { metricsServerHelmRepositoryBootstrap } from './helm-repository.js';

const RELEASE_ID = 'metricsServerHelmRelease';

const INSTALLED_CHART_VERSION = (() => {
  const history = `${RELEASE_ID}.status.history`;
  const matching = `${history}.filter(entry, has(entry.chartVersion))`;
  return `has(${history}) ? (size(${matching}) > 0 ? ${matching}[0].chartVersion : "") : ""`;
})();

/**
 * Build a Kubernetes `metrics-server` bootstrap composition with optional
 * build-time Helm lifecycle options or extra chart values.
 */
export function makeMetricsServerBootstrap(
  options: MetricsServerBootstrapOptions = {}
): CallableComposition<MetricsServerBootstrapConfig, MetricsServerBootstrapStatus> {
  assertMetricsServerBuildTimeValues(options.values);
  return kubernetesComposition(
    {
      name: options.name ?? 'metrics-server-bootstrap',
      kind: options.kind ?? 'MetricsServerBootstrap',
      spec: MetricsServerBootstrapConfigSchema,
      status: MetricsServerBootstrapStatusSchema,
    },
    (spec) => {
      singleton(metricsServerHelmRepositoryBootstrap, {
        id: 'metricsServerHelmRepository',
        spec: {
          name: DEFAULT_METRICS_SERVER_REPOSITORY_NAME,
          namespace: DEFAULT_FLUX_NAMESPACE,
          url: DEFAULT_METRICS_SERVER_REPOSITORY_URL,
        },
      });

      const release = metricsServerHelmRelease({
        name: spec.name,
        namespace: DEFAULT_FLUX_NAMESPACE,
        targetNamespace: Cel.default(spec.namespace, DEFAULT_METRICS_SERVER_NAMESPACE),
        version: Cel.default(spec.chartVersion, DEFAULT_METRICS_SERVER_CHART_VERSION),
        repositoryName: DEFAULT_METRICS_SERVER_REPOSITORY_NAME,
        repositoryNamespace: DEFAULT_FLUX_NAMESPACE,
        ...(options.install ? { install: options.install } : {}),
        ...(options.upgrade ? { upgrade: options.upgrade } : {}),
        ...(options.driftDetection ? { driftDetection: options.driftDetection } : {}),
        values: mapMetricsServerConfigToHelmValues(spec, options.values),
        id: RELEASE_ID,
      });

      const releaseStatus = helmReleaseConditionSummary(release);
      return {
        ready: releaseStatus.ready,
        failed: releaseStatus.failed,
        phase: releaseStatus.phase,
        version: Cel.expr<string>(INSTALLED_CHART_VERSION),
      };
    }
  );
}

/**
 * The default Kubernetes `metrics-server` bootstrap composition.
 */
export const metricsServerBootstrap: CallableComposition<
  MetricsServerBootstrapConfig,
  MetricsServerBootstrapStatus
> = makeMetricsServerBootstrap();

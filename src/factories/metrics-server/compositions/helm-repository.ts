import { kubernetesComposition } from '../../../core/composition/imperative.js';
import { Cel } from '../../../core/references/cel.js';
import type { CallableComposition } from '../../../core/types/deployment.js';
import { metricsServerHelmRepository } from '../resources/helm.js';
import {
  type MetricsServerHelmRepositorySingletonSpec,
  MetricsServerHelmRepositorySingletonSpecSchema,
  MetricsServerHelmRepositorySingletonStatusSchema,
} from '../types.js';

/**
 * Shared metrics-server `HelmRepository` singleton, so one install's teardown
 * cannot delete the chart source another release still resolves.
 */
export const metricsServerHelmRepositoryBootstrap: CallableComposition<
  MetricsServerHelmRepositorySingletonSpec,
  { ready: boolean }
> = kubernetesComposition(
  {
    name: 'metrics-server-helm-repository',
    kind: 'MetricsServerHelmRepository',
    spec: MetricsServerHelmRepositorySingletonSpecSchema,
    status: MetricsServerHelmRepositorySingletonStatusSchema,
  },
  (spec) => {
    const repository = metricsServerHelmRepository({
      name: spec.name,
      namespace: spec.namespace,
      url: spec.url,
      id: 'repository',
    });
    return {
      ready: Cel.expr<boolean>(
        repository.status.conditions,
        '.exists(c, c.type == "Ready" && c.status == "True")'
      ),
    };
  }
);

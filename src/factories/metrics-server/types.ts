// Kubernetes metrics-server types.
//
// Config contracts are interfaces and each ArkType schema is annotated with
// its interface so published declarations stay compact.

import type { V1ResourceRequirements, V1Toleration } from '@kubernetes/client-node';
import { type Type, type } from 'arktype';
import type { TypeKroChartValue } from '../../core/types/common.js';
import type { HelmReleaseLifecycleOptions } from '../helm/types.js';

// =============================================================================
// Bootstrap composition
// =============================================================================

/** Runtime spec of the metrics-server bootstrap composition. */
export interface MetricsServerBootstrapConfig {
  /** Helm release name. */
  name: string;
  /** Target namespace. @default 'kube-system' */
  namespace?: string;
  /** Chart version. @default DEFAULT_METRICS_SERVER_CHART_VERSION */
  chartVersion?: string;
  /** Number of metrics-server replicas. */
  replicas?: number;
  /** Container arguments. @default ['--kubelet-preferred-address-types=InternalIP'] */
  args?: string[];
  /** Pod resource requests and limits. */
  resources?: V1ResourceRequirements;
  /** Node label selectors. */
  nodeSelector?: Record<string, string>;
  /** Pod taint tolerations. */
  tolerations?: V1Toleration[];
  /** PriorityClassName for metrics-server pods. */
  priorityClassName?: string;
  /** Container image overrides. */
  image?: {
    repository?: string;
    tag?: string;
    pullPolicy?: 'Always' | 'IfNotPresent' | 'Never';
  };
}

/** Observed status of the metrics-server bootstrap composition. */
export interface MetricsServerBootstrapStatus {
  ready: boolean;
  failed: boolean;
  phase: 'Ready' | 'Installing' | 'Failed';
  /** Chart version Flux installed, read from the release history. */
  version: string;
}

/** Build-time options of {@link makeMetricsServerBootstrap}. Must be concrete. */
export interface MetricsServerBootstrapOptions extends HelmReleaseLifecycleOptions {
  /** Composition name. @default 'metrics-server-bootstrap' */
  name?: string;
  /** Custom resource kind. @default 'MetricsServerBootstrap' */
  kind?: string;
  /**
   * Raw chart values for chart settings the spec does not map, applied at build
   * time. Setting a value the spec maps throws a `ValidationError`.
   */
  values?: Record<string, unknown>;
}

/** ArkType schema for {@link MetricsServerBootstrapConfig}. */
export const MetricsServerBootstrapConfigSchema: Type<MetricsServerBootstrapConfig> = type({
  name: 'string > 0',
  'namespace?': 'string > 0',
  'chartVersion?': 'string > 0',
  'replicas?': 'number.integer >= 1',
  'args?': 'string[]',
  'resources?': {
    'limits?': 'Record<string, string>',
    'requests?': 'Record<string, string>',
  },
  'nodeSelector?': 'Record<string, string>',
  'tolerations?': type({
    'key?': 'string',
    'operator?': '"Exists" | "Equal"',
    'value?': 'string',
    'effect?': '"NoSchedule" | "PreferNoSchedule" | "NoExecute"',
    'tolerationSeconds?': 'number.integer',
  }).array(),
  'priorityClassName?': 'string > 0',
  'image?': {
    'repository?': 'string > 0',
    'tag?': 'string > 0',
    'pullPolicy?': '"Always" | "IfNotPresent" | "Never"',
  },
});

/** ArkType schema for {@link MetricsServerBootstrapStatus}. */
export const MetricsServerBootstrapStatusSchema: Type<MetricsServerBootstrapStatus> = type({
  ready: 'boolean',
  failed: 'boolean',
  phase: '"Ready" | "Installing" | "Failed"',
  version: 'string',
});

/** Spec of the shared metrics-server `HelmRepository` singleton. */
export interface MetricsServerHelmRepositorySingletonSpec {
  name: string;
  namespace: string;
  url: string;
}

/** ArkType schema for {@link MetricsServerHelmRepositorySingletonSpec}. */
export const MetricsServerHelmRepositorySingletonSpecSchema: Type<MetricsServerHelmRepositorySingletonSpec> =
  type({
    name: 'string > 0',
    namespace: 'string > 0',
    url: 'string > 0',
  });

/** ArkType schema for the shared `HelmRepository` singleton status. */
export const MetricsServerHelmRepositorySingletonStatusSchema: Type<{ ready: boolean }> = type({
  ready: 'boolean',
});

// =============================================================================
// Helm resources
// =============================================================================

/** Configuration for the metrics-server Flux `HelmRepository`. */
export interface MetricsServerHelmRepositoryConfig {
  /** Repository name. @default DEFAULT_METRICS_SERVER_REPOSITORY_NAME */
  name?: string;
  /** Namespace for the HelmRepository. @default 'flux-system' */
  namespace?: string;
  /** Repository URL. @default DEFAULT_METRICS_SERVER_REPOSITORY_URL */
  url?: string;
  /** Sync interval. @default '1h' */
  interval?: string;
  /** Resource ID for composition references. */
  id?: string;
}

/** Configuration for the metrics-server Flux `HelmRelease`. */
export interface MetricsServerHelmReleaseConfig extends HelmReleaseLifecycleOptions {
  /** Release name. */
  name: string;
  /** Namespace of the HelmRelease object. @default 'flux-system' */
  namespace?: string;
  /** Target namespace where metrics-server is installed. @default 'kube-system' */
  targetNamespace?: string;
  /** Chart version. @default DEFAULT_METRICS_SERVER_CHART_VERSION */
  version?: string;
  /** HelmRepository name. @default DEFAULT_METRICS_SERVER_REPOSITORY_NAME */
  repositoryName?: string;
  /** HelmRepository namespace. @default config.namespace ?? 'flux-system' */
  repositoryNamespace?: string;
  /** Reconciliation interval. @default '10m' */
  interval?: string;
  /** Chart values. */
  values?: TypeKroChartValue<Record<string, unknown>>;
  /** Resource ID for composition references. */
  id?: string;
}

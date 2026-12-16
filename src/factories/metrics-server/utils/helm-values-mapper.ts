import { ValidationError } from '../../../core/errors.js';
import { Cel } from '../../../core/references/cel.js';
import { isCelExpression, isKubernetesRef } from '../../../utils/type-guards.js';
import { DEFAULT_METRICS_SERVER_ARGS } from '../constants.js';
import type { MetricsServerBootstrapConfig } from '../types.js';

function prune(value: unknown): unknown {
  if (
    value === null ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    isKubernetesRef(value) ||
    isCelExpression(value)
  ) {
    return value;
  }
  const pruned: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(value)) {
    const next = prune(child);
    if (next !== undefined) pruned[key] = next;
  }
  return Object.keys(pruned).length > 0 ? pruned : undefined;
}

const SPEC_MAPPED_VALUES: ReadonlySet<string> = new Set([
  'replicas',
  'args',
  'resources',
  'nodeSelector',
  'tolerations',
  'priorityClassName',
  'image',
]);

function isUnsafeKey(key: string): boolean {
  return key === '__proto__' || key === 'constructor' || key === 'prototype';
}

/**
 * Reject build-time `values` that set a chart value the spec maps.
 *
 * @throws {ValidationError} naming the spec field to use instead.
 */
export function assertMetricsServerBuildTimeValues(
  values: Record<string, unknown> | undefined
): void {
  if (!values) return;
  const conflicts: string[] = [];
  for (const key of Object.keys(values)) {
    if (isUnsafeKey(key)) continue;
    if (SPEC_MAPPED_VALUES.has(key)) conflicts.push(key);
  }
  if (conflicts.length === 0) return;
  const paths = conflicts.map((path) => `values.${path}`).join(', ');
  throw new ValidationError(
    `metrics-server build-time ${paths} ${conflicts.length === 1 ? 'sets a chart value' : 'set chart values'} the spec maps. ` +
      'Set it through the spec instead (' +
      conflicts.map((path) => `spec.${path}`).join(', ') +
      ').',
    'MetricsServerBootstrap',
    'values',
    `values.${conflicts[0]}`,
    conflicts.map((path) => `Move values.${path} to spec.${path}.`)
  );
}

/**
 * Map a `MetricsServerBootstrapConfig` to `metrics-server` Helm chart values.
 *
 * Defaults `args` to `['--kubelet-preferred-address-types=InternalIP']` in both
 * direct and KRO modes so metrics-server connects to kubelets over internal IPs.
 */
export function mapMetricsServerConfigToHelmValues(
  config: MetricsServerBootstrapConfig,
  values?: Record<string, unknown>
): Record<string, unknown> {
  assertMetricsServerBuildTimeValues(values);
  const mapped = {
    replicas: config.replicas,
    args: Cel.default(config.args, [...DEFAULT_METRICS_SERVER_ARGS]),
    resources: config.resources,
    nodeSelector: config.nodeSelector,
    tolerations: config.tolerations,
    priorityClassName: config.priorityClassName,
    image: config.image,
  };
  const pruned = (prune(mapped) ?? {}) as Record<string, unknown>;
  if (!values) return pruned;
  const merged: Record<string, unknown> = { ...pruned };
  for (const [key, value] of Object.entries(values)) {
    if (isUnsafeKey(key)) continue;
    merged[key] = value;
  }
  return merged;
}

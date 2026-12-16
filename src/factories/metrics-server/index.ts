/**
 * Kubernetes metrics-server integration.
 *
 * Installs `metrics-server` from the official kubernetes-sigs Helm repository
 * through Flux, defaulting container arguments to internal node IPs.
 *
 * @see docs/api/metrics-server/index.md
 */
export * from './compositions/index.js';
export * from './constants.js';
export * from './resources/index.js';
export type * from './types.js';
export {
  MetricsServerBootstrapConfigSchema,
  MetricsServerBootstrapStatusSchema,
} from './types.js';
export * from './utils/index.js';

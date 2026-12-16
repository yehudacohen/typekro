// Kubernetes metrics-server factory constants.
//
// Verified against the official `metrics-server` Helm chart published at
// https://kubernetes-sigs.github.io/metrics-server/.

/** Pinned chart version. */
export const DEFAULT_METRICS_SERVER_CHART_VERSION = '3.13.0';
/** Chart name inside the official metrics-server Helm repository. */
export const METRICS_SERVER_CHART_NAME = 'metrics-server';
/** Official kubernetes-sigs metrics-server Helm repository URL. */
export const DEFAULT_METRICS_SERVER_REPOSITORY_URL =
  'https://kubernetes-sigs.github.io/metrics-server/';
/** Default Flux `HelmRepository` name. */
export const DEFAULT_METRICS_SERVER_REPOSITORY_NAME = 'metrics-server-repo';
/** Default Helm release name. */
export const DEFAULT_METRICS_SERVER_NAME = 'metrics-server';
/** Default target namespace. */
export const DEFAULT_METRICS_SERVER_NAMESPACE = 'kube-system';
/**
 * Default container arguments passed to metrics-server so it connects to
 * kubelets over node internal IPs out of the box.
 */
export const DEFAULT_METRICS_SERVER_ARGS = [
  '--kubelet-preferred-address-types=InternalIP',
] as const;

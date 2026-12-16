import { describe, expect, it } from 'bun:test';
import yaml from 'js-yaml';
import { ValidationError } from '../../../src/core/errors.js';
import {
  DEFAULT_METRICS_SERVER_ARGS,
  DEFAULT_METRICS_SERVER_CHART_VERSION,
  DEFAULT_METRICS_SERVER_NAMESPACE,
  DEFAULT_METRICS_SERVER_REPOSITORY_NAME,
  DEFAULT_METRICS_SERVER_REPOSITORY_URL,
  makeMetricsServerBootstrap,
  mapMetricsServerConfigToHelmValues,
  metricsServerBootstrap,
  metricsServerHelmRelease,
  metricsServerHelmRepository,
} from '../../../src/factories/metrics-server/index.js';

describe('metrics-server Helm resources', () => {
  it('creates a Flux HelmRepository with official kubernetes-sigs defaults', () => {
    const repo = metricsServerHelmRepository({ id: 'metricsRepo' });
    expect(repo.apiVersion).toBe('source.toolkit.fluxcd.io/v1');
    expect(repo.kind).toBe('HelmRepository');
    expect(repo.metadata.name).toBe(DEFAULT_METRICS_SERVER_REPOSITORY_NAME);
    expect(repo.metadata.namespace).toBe('flux-system');
    expect(repo.spec.url).toBe(DEFAULT_METRICS_SERVER_REPOSITORY_URL);
    expect(repo.readinessEvaluator).toBeDefined();
  });

  it('creates a Flux HelmRelease with pinned chart version and lifecycle defaults', () => {
    const release = metricsServerHelmRelease({
      name: 'metrics-server',
      id: 'metricsRelease',
      values: { args: [...DEFAULT_METRICS_SERVER_ARGS] },
    });
    expect(release.apiVersion).toBe('helm.toolkit.fluxcd.io/v2');
    expect(release.kind).toBe('HelmRelease');
    expect(release.metadata.namespace).toBe('flux-system');
    expect(release.spec.targetNamespace).toBe(DEFAULT_METRICS_SERVER_NAMESPACE);
    expect(release.spec.releaseName).toBe('metrics-server');
    expect(release.spec.chart.spec.chart).toBe('metrics-server');
    expect(release.spec.chart.spec.version).toBe(DEFAULT_METRICS_SERVER_CHART_VERSION);
    expect(release.spec.chart.spec.sourceRef.name).toBe(DEFAULT_METRICS_SERVER_REPOSITORY_NAME);
    expect(release.readinessEvaluator).toBeDefined();
  });
});

describe('mapMetricsServerConfigToHelmValues', () => {
  it('defaults args to --kubelet-preferred-address-types=InternalIP', () => {
    expect(mapMetricsServerConfigToHelmValues({ name: 'metrics-server' })).toEqual({
      args: ['--kubelet-preferred-address-types=InternalIP'],
    });
  });

  it('maps placement, resources, replicas, custom args, and build-time overlay values', () => {
    const values = mapMetricsServerConfigToHelmValues(
      {
        name: 'metrics-server',
        replicas: 2,
        args: ['--kubelet-preferred-address-types=InternalIP', '--kubelet-insecure-tls'],
        nodeSelector: { 'node-pool': 'system' },
        tolerations: [{ key: 'system', operator: 'Exists', effect: 'NoSchedule' }],
        resources: {
          requests: { cpu: '25m', memory: '64Mi' },
          limits: { memory: '256Mi' },
        },
      },
      { podDisruptionBudget: { enabled: true, minAvailable: 1 } }
    );

    expect(values).toEqual({
      replicas: 2,
      args: ['--kubelet-preferred-address-types=InternalIP', '--kubelet-insecure-tls'],
      nodeSelector: { 'node-pool': 'system' },
      tolerations: [{ key: 'system', operator: 'Exists', effect: 'NoSchedule' }],
      resources: {
        requests: { cpu: '25m', memory: '64Mi' },
        limits: { memory: '256Mi' },
      },
      podDisruptionBudget: { enabled: true, minAvailable: 1 },
    });
  });

  it('rejects build-time values that conflict with spec-mapped keys', () => {
    expect(() =>
      makeMetricsServerBootstrap({ values: { args: ['--kubelet-insecure-tls'] } })
    ).toThrow(ValidationError);
    expect(() => makeMetricsServerBootstrap({ values: { tolerations: [] } })).toThrow(
      ValidationError
    );
  });
});

describe('metricsServerBootstrap', () => {
  it('serializes cleanly in KRO mode with zero dropped status leaves', () => {
    const rgdYaml = metricsServerBootstrap.factory('kro', { allowLiteralStatus: false }).toYaml();
    const docs = yaml.loadAll(rgdYaml) as Array<{
      kind?: string;
      metadata?: { name?: string };
      spec?: {
        resources?: Array<{
          id?: string;
          template?: { kind?: string; spec?: Record<string, unknown> };
        }>;
      };
    }>;
    const rgd = docs.find(
      (doc) =>
        doc?.kind === 'ResourceGraphDefinition' &&
        doc?.metadata?.name === 'metrics-server-bootstrap'
    );
    expect(rgd).toBeDefined();
    const release = rgd?.spec?.resources?.find((r) => r.id === 'metricsServerHelmRelease');
    expect(release?.template?.kind).toBe('HelmRelease');
  });

  it('renders direct mode manifests with default InternalIP args and custom placement', () => {
    const directYaml = metricsServerBootstrap.factory('direct').toYaml({
      name: 'metrics-server',
      namespace: 'kube-system',
      chartVersion: '3.13.0',
      nodeSelector: { role: 'system' },
      tolerations: [{ key: 'system', operator: 'Exists', effect: 'NoSchedule' }],
      resources: {
        requests: { cpu: '25m', memory: '64Mi' },
        limits: { memory: '256Mi' },
      },
    });
    const docs = yaml.loadAll(directYaml) as Array<{
      kind?: string;
      spec?: {
        targetNamespace?: string;
        chart?: { spec?: { version?: string } };
        values?: Record<string, unknown>;
      };
    }>;
    const release = docs.find((doc) => doc?.kind === 'HelmRelease');
    expect(release).toBeDefined();
    expect(release?.spec?.targetNamespace).toBe('kube-system');
    expect(release?.spec?.chart?.spec?.version).toBe('3.13.0');
    expect(release?.spec?.values).toEqual({
      args: ['--kubelet-preferred-address-types=InternalIP'],
      nodeSelector: { role: 'system' },
      tolerations: [{ key: 'system', operator: 'Exists', effect: 'NoSchedule' }],
      resources: {
        requests: { cpu: '25m', memory: '64Mi' },
        limits: { memory: '256Mi' },
      },
    });
  });
});

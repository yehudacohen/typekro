import { describe, expect, it } from 'bun:test';
import * as metricsServer from '../../../src/factories/metrics-server/index.js';
import * as root from '../../../src/index.js';

describe('typekro/metrics-server exports', () => {
  it('exports bootstrap, Helm factories, values mapper, and constants', () => {
    expect(metricsServer.metricsServerBootstrap).toBeDefined();
    expect(metricsServer.makeMetricsServerBootstrap).toBeTypeOf('function');
    expect(metricsServer.metricsServerHelmRepositoryBootstrap).toBeDefined();
    expect(metricsServer.metricsServerHelmRepository).toBeTypeOf('function');
    expect(metricsServer.metricsServerHelmRelease).toBeTypeOf('function');
    expect(metricsServer.metricsServerHelmReleaseReadinessEvaluator).toBeTypeOf('function');
    expect(metricsServer.mapMetricsServerConfigToHelmValues).toBeTypeOf('function');
    expect(metricsServer.assertMetricsServerBuildTimeValues).toBeTypeOf('function');
    expect(metricsServer.DEFAULT_METRICS_SERVER_ARGS).toEqual([
      '--kubelet-preferred-address-types=InternalIP',
    ]);
    expect(metricsServer.DEFAULT_METRICS_SERVER_REPOSITORY_URL).toBe(
      'https://kubernetes-sigs.github.io/metrics-server/'
    );
  });

  it('stays out of the root barrel', () => {
    expect(Object.keys(root)).not.toContain('metricsServerBootstrap');
    expect(Object.keys(root)).not.toContain('metricsServerHelmRelease');
  });
});

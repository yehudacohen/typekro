import { describe, expect, it } from 'bun:test';
import {
  getPortableReadinessStrategy,
  resolvePortableReadinessStrategy,
} from '../../../src/core/readiness/portable-strategies.js';
import { envoyProxy } from '../../../src/factories/envoy-ai-gateway/index.js';

describe('EnvoyProxy Factory', () => {
  it('creates a gateway.envoyproxy.io/v1alpha1 EnvoyProxy with Kubernetes provider and access logs', () => {
    const proxy = envoyProxy({
      id: 'edgeProxy',
      name: 'edge-proxy',
      namespace: 'envoy-gateway-system',
      spec: {
        telemetry: {
          accessLog: {
            settings: [
              {
                type: 'Route',
                matches: ['request.host == "api.example.com" && request.method == "POST"'],
                format: {
                  type: 'JSON',
                  json: {
                    host: 'api.example.com',
                    status: '%RESPONSE_CODE%',
                    durationMs: '%DURATION%',
                  },
                },
                sinks: [{ type: 'File', file: { path: '/dev/stdout' } }],
              },
            ],
          },
        },
        provider: {
          type: 'Kubernetes',
          kubernetes: {
            envoyService: {
              type: 'ClusterIP',
              annotations: { 'service.beta.kubernetes.io/aws-load-balancer-scheme': 'internal' },
            },
            envoyDeployment: {
              replicas: 2,
              pod: {
                nodeSelector: { 'node-pool': 'system' },
                tolerations: [{ key: 'system', operator: 'Exists', effect: 'NoSchedule' }],
              },
              container: {
                resources: {
                  requests: { cpu: '100m', memory: '128Mi' },
                  limits: { memory: '512Mi' },
                },
              },
            },
          },
        },
      },
    });

    expect(proxy.apiVersion).toBe('gateway.envoyproxy.io/v1alpha1');
    expect(proxy.kind).toBe('EnvoyProxy');
    expect(proxy.metadata.name).toBe('edge-proxy');
    expect(proxy.metadata.namespace).toBe('envoy-gateway-system');
    expect(proxy.spec.provider?.kubernetes?.envoyService?.type).toBe('ClusterIP');
    expect(proxy.spec.provider?.kubernetes?.envoyDeployment?.replicas).toBe(2);
    expect(proxy.spec.telemetry?.accessLog?.settings).toHaveLength(1);
  });

  it('attaches a portable observed-resource readiness evaluator', () => {
    const proxy = envoyProxy({
      name: 'minimal-proxy',
      namespace: 'envoy-gateway-system',
      spec: { telemetry: { accessLog: { disable: true } } },
    });

    expect(proxy.readinessEvaluator).toBeDefined();
    const strategy = getPortableReadinessStrategy(proxy.readinessEvaluator!);
    expect(strategy).toEqual({
      kind: 'registered',
      id: 'typekro.readiness.observed-resource',
      revision: '1',
    });
    const restored = resolvePortableReadinessStrategy(structuredClone(strategy!));
    expect(restored?.({ metadata: { uid: 'proxy-uid' } })?.ready).toBe(true);
    expect(restored?.({})?.ready).toBe(false);
  });
});

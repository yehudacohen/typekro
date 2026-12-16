---
title: Metrics Server
description: Install Kubernetes metrics-server through Flux with typed placement, resources, and InternalIP defaults
---

# Metrics Server

Install Kubernetes [`metrics-server`](https://github.com/kubernetes-sigs/metrics-server)
from the official `kubernetes-sigs` Helm repository through a Flux
`HelmRepository` and `HelmRelease`, enabling `kubectl top` and
`HorizontalPodAutoscaler` pod CPU/memory metrics out of the box.

Verified against the `metrics-server` Helm chart **3.13.0** from
`https://kubernetes-sigs.github.io/metrics-server/`.

## Import

```typescript
import {
  metricsServerBootstrap,
  metricsServerHelmRelease,
  metricsServerHelmRepository,
} from 'typekro/metrics-server';
```

The integration is a subpath export only. The root `typekro` entry does not
re-export it.

## Quick Example

```typescript
import { metricsServerBootstrap } from 'typekro/metrics-server';

const factory = metricsServerBootstrap.factory('kro', { namespace: 'platform' });

await factory.deploy({
  name: 'metrics-server',
  namespace: 'kube-system',
  nodeSelector: { 'node-pool': 'system' },
  tolerations: [{ key: 'system', operator: 'Exists', effect: 'NoSchedule' }],
  resources: {
    requests: { cpu: '25m', memory: '64Mi' },
    limits: { memory: '256Mi' },
  },
});
```

## Available Factories

| Export | Description |
|---|---|
| `metricsServerBootstrap` | Bootstrap composition with default build-time options |
| `makeMetricsServerBootstrap(options)` | Build the bootstrap with custom Flux lifecycle options or extra chart values |
| `metricsServerHelmRepository` | Flux `HelmRepository` for `https://kubernetes-sigs.github.io/metrics-server/` |
| `metricsServerHelmRelease` | Flux `HelmRelease` installing the `metrics-server` chart |
| `mapMetricsServerConfigToHelmValues` | Map a bootstrap spec to `metrics-server` chart values |

## Runtime Spec

| Field | Default | Notes |
|---|---|---|
| `name` | required | Helm release name |
| `namespace` | `kube-system` | Target namespace |
| `chartVersion` | `3.13.0` | Chart version in the `kubernetes-sigs` repository |
| `args` | `['--kubelet-preferred-address-types=InternalIP']` | Container arguments passed to `metrics-server` |
| `replicas` | chart default | Number of `metrics-server` replicas |
| `resources` | chart default | Pod CPU/memory `requests` and `limits` |
| `nodeSelector` | none | Pod node selector labels |
| `tolerations` | none | Pod taint tolerations |
| `priorityClassName` | chart default | Priority class name |
| `image` | chart default | Container image `repository`, `tag`, and `pullPolicy` |

## Status Contract

| Field | Source |
|---|---|
| `ready` | The HelmRelease's `Ready` condition is `True` for the current generation |
| `failed` | The HelmRelease's `Ready` condition is `False` for the current generation |
| `phase` | `Ready`, `Failed`, or `Installing` |
| `version` | Chart version Flux installed, projected from `status.history` |

## Next Steps

- [Flux Factories](/api/flux/) — HelmRelease lifecycle and CRD policies
- [Vertical Pod Autoscaler](/api/vpa/) — Right-sizing workloads alongside metrics-server
- [Kubernetes metrics-server](https://github.com/kubernetes-sigs/metrics-server) — Upstream repository

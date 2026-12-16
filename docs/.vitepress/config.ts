import { defineConfig } from 'vitepress';
import { withMermaid } from 'vitepress-plugin-mermaid';

export default withMermaid(
  defineConfig({
    title: 'TypeKro',
    description:
      'A Kubernetes control plane aware framework for operating kubernetes like a programmer.',
    base: '/',

    head: [
      ['link', { rel: 'icon', href: '/favicon.svg', type: 'image/svg+xml' }],
      ['link', { rel: 'apple-touch-icon', href: '/typekro-crow.svg' }],
      ['meta', { name: 'theme-color', content: '#1E40AF' }],
      ['link', { rel: 'canonical', href: 'https://typekro.run' }],
      ['meta', { property: 'og:url', content: 'https://typekro.run' }],
      ['meta', { name: 'og:type', content: 'website' }],
      ['meta', { name: 'og:locale', content: 'en' }],
      ['meta', { name: 'og:site_name', content: 'TypeKro' }],
      ['meta', { name: 'og:image', content: '/typekro-logo.svg' }],
    ],

    sitemap: {
      hostname: 'https://typekro.run',
    },

    themeConfig: {
      logo: '/typekro-crow.svg',

      nav: [
        { text: 'Get Started', link: '/guide/getting-started' },
        { text: 'Guide', link: '/guide/philosophy' },
        { text: 'Examples', link: '/examples/basic-webapp' },
        { text: 'API Reference', link: '/api/' },
        { text: 'Advanced', link: '/advanced/arktype-schemas' },
        { text: 'Discord', link: 'https://discord.gg/kKNSDDjW' },
      ],

      sidebar: {
        '/guide/': [
          {
            text: 'Guide',
            items: [
              { text: 'Getting Started', link: '/guide/getting-started' },
              { text: 'Philosophy', link: '/guide/philosophy' },
              { text: 'Magic Proxy System', link: '/guide/magic-proxy' },
              { text: 'JavaScript to CEL', link: '/guide/javascript-to-cel' },
              { text: 'Deployment Modes', link: '/guide/deployment-modes' },
              { text: 'Aspects', link: '/guide/aspects' },
              { text: 'Resource Scopes & Lifecycle', link: '/guide/resource-scopes' },
              { text: 'External References', link: '/guide/external-references' },
              { text: 'Type Safety Patterns', link: '/guide/type-safety' },
              { text: 'Troubleshooting', link: '/guide/troubleshooting' },
            ],
          },
        ],
        '/api/': [
          {
            text: 'Core API',
            items: [
              { text: 'Overview', link: '/api/' },
              { text: 'Import Patterns', link: '/api/imports' },
              { text: 'kubernetesComposition', link: '/api/kubernetes-composition' },
              { text: 'Aspects', link: '/api/aspects' },
              { text: 'CEL Expressions', link: '/api/cel' },
              { text: 'YAML & Helm Integration', link: '/api/yaml-closures' },
              { text: 'Container Build', link: '/api/containers/' },
              { text: 'Types', link: '/api/types' },
            ],
          },
          {
            text: 'Factory Functions',
            items: [
              { text: 'Overview', link: '/api/factories/' },
              { text: 'Workloads', link: '/api/factories/workloads' },
              { text: 'Networking', link: '/api/factories/networking' },
              { text: 'Config', link: '/api/factories/config' },
              { text: 'Storage', link: '/api/factories/storage' },
              { text: 'RBAC', link: '/api/factories/rbac' },
              { text: 'YAML', link: '/api/factories/yaml' },
            ],
          },
          {
            text: 'Ecosystems',
            collapsed: false,
            items: [
              {
                text: 'Core & Compositions',
                collapsed: false,
                items: [
                  { text: 'Agent Substrate', link: '/api/agent-substrate/' },
                  { text: 'Flux', link: '/api/flux/' },
                  { text: 'Kro', link: '/api/kro/' },
                  { text: 'Kro Runtime Bootstrap', link: '/api/kro/compositions/runtime' },
                  { text: 'Kubernetes', link: '/api/kubernetes/' },
                  { text: 'Web App Compositions', link: '/api/webapp/' },
                ],
              },
              {
                text: 'Networking, Gateways & DNS',
                collapsed: true,
                items: [
                  { text: 'APISIX', link: '/api/apisix/' },
                  {
                    text: 'AWS Load Balancer Controller',
                    link: '/api/aws-load-balancer-controller/',
                  },
                  { text: 'Caddy', link: '/api/caddy/' },
                  { text: 'Cilium', link: '/api/cilium/' },
                  { text: 'Envoy AI Gateway', link: '/api/envoy-ai-gateway/' },
                  { text: 'External-DNS', link: '/api/external-dns/' },
                  { text: 'Gateway API', link: '/api/gateway-api/' },
                  { text: 'Traefik', link: '/api/traefik/' },
                ],
              },
              {
                text: 'Security, Identity & Secrets',
                collapsed: true,
                items: [
                  { text: 'Cert-Manager', link: '/api/cert-manager/' },
                  { text: 'CrowdSec', link: '/api/crowdsec/' },
                  { text: 'External Secrets', link: '/api/external-secrets/' },
                  { text: 'Ory', link: '/api/ory/' },
                  { text: 'Pebble', link: '/api/pebble/' },
                ],
              },
              {
                text: 'Databases, Caches & Storage',
                collapsed: true,
                items: [
                  { text: 'ClickHouse', link: '/api/clickhouse/' },
                  { text: 'ClickHouse Schema (Alchemy)', link: '/api/alchemy/clickhouse-schema' },
                  { text: 'CloudNativePG', link: '/api/cnpg/' },
                  { text: 'OpenSearch', link: '/api/opensearch/' },
                  { text: 'Rook/Ceph Object Storage', link: '/api/rook/' },
                  { text: 'Valkey', link: '/api/valkey/' },
                ],
              },
              {
                text: 'Messaging & Workflows',
                collapsed: true,
                items: [
                  { text: 'Dagster OSS', link: '/api/dagster/' },
                  { text: 'Hatchet', link: '/api/hatchet/' },
                  { text: 'Inngest', link: '/api/inngest/' },
                  { text: 'NATS / JetStream', link: '/api/nats/' },
                  { text: 'Rivet', link: '/api/rivet/' },
                ],
              },
              {
                text: 'Scaling & Registry',
                collapsed: true,
                items: [
                  { text: 'Harbor', link: '/api/harbor/' },
                  { text: 'Karpenter', link: '/api/karpenter/' },
                  { text: 'KEDA', link: '/api/keda/' },
                  { text: 'Metrics Server', link: '/api/metrics-server/' },
                  { text: 'Vertical Pod Autoscaler', link: '/api/vpa/' },
                ],
              },
              {
                text: 'Observability & Search',
                collapsed: true,
                items: [
                  { text: 'ClickStack (HyperDX)', link: '/api/clickstack/' },
                  { text: 'SearXNG', link: '/api/searxng/' },
                ],
              },
            ],
          },
        ],
        '/examples/': [
          {
            text: 'Examples',
            items: [
              { text: 'Basic Web App', link: '/examples/basic-webapp' },
              { text: 'Database App', link: '/examples/database-app' },
              { text: 'Helm Integration', link: '/examples/helm-integration' },
              { text: 'Multi-Environment', link: '/examples/multi-environment' },
              { text: 'Collections & forEach', link: '/examples/collections' },
              { text: 'Custom CRD', link: '/examples/custom-crd' },
            ],
          },
        ],
        '/advanced/': [
          {
            text: 'Advanced Topics',
            items: [
              { text: 'ArkType Schemas', link: '/advanced/arktype-schemas' },
              { text: 'Custom Integrations', link: '/advanced/custom-integrations' },
              { text: 'Alchemy Integration', link: '/advanced/alchemy-integration' },
              { text: 'Migration Guide', link: '/advanced/migration' },
              { text: 'Resource IDs', link: '/advanced/resource-ids' },
              { text: 'Integration Skill', link: '/advanced/integration-skill' },
            ],
          },
        ],
      },

      socialLinks: [
        { icon: 'github', link: 'https://github.com/yehudacohen/typekro' },
        { icon: 'npm', link: 'https://www.npmjs.com/package/typekro' },
        { icon: 'discord', link: 'https://discord.gg/kKNSDDjW' },
      ],

      footer: {
        message: 'Released under the Apache 2.0 License.',
        copyright: 'Copyright © 2024-present TypeKro Contributors',
      },

      search: {
        provider: 'local',
      },

      editLink: {
        pattern: 'https://github.com/yehudacohen/typekro/edit/main/docs/:path',
        text: 'Edit this page on GitHub',
      },
    },

    markdown: {
      theme: {
        light: 'github-light',
        dark: 'github-dark',
      },
      codeTransformers: [],
    },

    mermaid: {
      theme: 'default',
    },

    ignoreDeadLinks: [/typekro-examples$/, /discord\.gg\/typekro$/],
  })
);

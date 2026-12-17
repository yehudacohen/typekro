/**
 * The provider's drift checks and identity reads share one client per effective kubeconfig, so API
 * discovery runs once per kind instead of once per check, and a changed kubeconfig (a rotated
 * token, another context, a `server` override) always gets a client of its own.
 */
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import * as http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  clearSharedReadClientsForTest,
  detectKroResourceIdentityDriftForTest,
  sharedReadClientForTest,
} from '../../../src/alchemy/resource-registration.js';
import type {
  SerializableKubeConfigOptions,
  TypeKroResource,
  TypeKroResourceProps,
} from '../../../src/alchemy/types.js';
import type { Enhanced, KubernetesResource } from '../../../src/core/types/kubernetes.js';

type Resource = Enhanced<unknown, unknown>;

const TOKEN_VARIABLE = 'TYPEKRO_SHARED_READ_CLIENT_TEST_TOKEN';

const namespace: KubernetesResource = {
  apiVersion: 'v1',
  kind: 'Namespace',
  metadata: { name: 'demo', uid: 'uid-1', resourceVersion: '10' },
  status: { phase: 'Active' },
};

interface FakeApiServer {
  readonly url: string;
  /** Request paths received, in order. */
  readonly paths: string[];
  /** The Authorization header of each request, in order. */
  readonly authorizations: (string | undefined)[];
  close(): Promise<void>;
}

/** Just enough of an API server for a Namespace read: core/v1 discovery and the object. */
async function fakeApiServer(): Promise<FakeApiServer> {
  const paths: string[] = [];
  const authorizations: (string | undefined)[] = [];
  const server = http.createServer((req, res) => {
    const path = req.url?.split('?')[0] ?? '';
    paths.push(path);
    authorizations.push(req.headers.authorization);
    const send = (body: unknown) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (path === '/api/v1') {
      send({
        kind: 'APIResourceList',
        groupVersion: 'v1',
        resources: [
          {
            name: 'namespaces',
            singularName: 'namespace',
            namespaced: false,
            kind: 'Namespace',
            verbs: ['get'],
          },
        ],
      });
    } else if (path === '/api/v1/namespaces/demo') {
      send(namespace);
    } else {
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ kind: 'Status', code: 404, reason: 'NotFound' }));
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  return {
    url: `http://127.0.0.1:${port}`,
    paths,
    authorizations,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

/** Handler props whose kubeconfig takes its bearer token from {@link TOKEN_VARIABLE}. */
function propsFor(
  server: string,
  overrides: Partial<SerializableKubeConfigOptions> = {}
): TypeKroResourceProps<Resource> {
  return {
    resource: namespace,
    namespace: 'default',
    deploymentStrategy: 'direct',
    kubeConfigOptions: {
      cluster: { name: 'test', server, skipTLSVerify: true },
      user: { name: 'test-user' },
      credentialBindings: { '/user/token': { kind: 'environment', name: TOKEN_VARIABLE } },
      ...overrides,
    },
  } as TypeKroResourceProps<Resource>;
}

function outputFor(props: TypeKroResourceProps<Resource>): TypeKroResource<Resource> {
  return {
    ...props,
    deployedResource: namespace,
    ready: true,
    deployedAt: 1,
  } as TypeKroResource<Resource>;
}

const savedToken = process.env[TOKEN_VARIABLE];
beforeEach(() => {
  clearSharedReadClientsForTest();
  process.env[TOKEN_VARIABLE] = 'token-1';
});
afterEach(() => {
  clearSharedReadClientsForTest();
  if (savedToken === undefined) delete process.env[TOKEN_VARIABLE];
  else process.env[TOKEN_VARIABLE] = savedToken;
});

describe('the provider shared read client', () => {
  it('runs API discovery once across repeated drift checks of the same kubeconfig', async () => {
    const server = await fakeApiServer();
    try {
      const props = propsFor(server.url);
      for (let check = 0; check < 3; check++) {
        await expect(
          detectKroResourceIdentityDriftForTest(props, outputFor(props))
        ).resolves.toBeUndefined();
      }

      expect(server.paths.filter((path) => path === '/api/v1')).toHaveLength(1);
      expect(server.paths.filter((path) => path === '/api/v1/namespaces/demo')).toHaveLength(3);
    } finally {
      await server.close();
    }
  });

  it('uses a rotated bearer token on the very next check', async () => {
    const server = await fakeApiServer();
    try {
      const props = propsFor(server.url);
      await detectKroResourceIdentityDriftForTest(props, outputFor(props));
      const before = sharedReadClientForTest(props, 'test');

      process.env[TOKEN_VARIABLE] = 'token-2'; // the host re-rendered the credential
      await detectKroResourceIdentityDriftForTest(props, outputFor(props));
      const after = sharedReadClientForTest(props, 'test');

      expect(after).not.toBe(before);
      expect(after.kubeConfig.getCurrentUser()?.token).toBe('token-2');
      expect(server.authorizations.at(-1)).toBe('Bearer token-2');
      expect(server.authorizations.filter((value) => value === 'Bearer token-1').length).toBe(2);
    } finally {
      await server.close();
    }
  });

  it('reuses one client for the same kubeconfig across phases, and builds another for another cluster', () => {
    const props = propsFor('https://one.example.invalid:6443');
    const first = sharedReadClientForTest(props, 'drift');
    expect(sharedReadClientForTest(props, 'identity')).toBe(first);

    const other = sharedReadClientForTest(propsFor('https://two.example.invalid:6443'), 'drift');
    expect(other).not.toBe(first);
    expect(other.kubeConfig.getCurrentCluster()?.server).toBe('https://two.example.invalid:6443');
  });

  describe('with a kubeconfig file', () => {
    let directory: string;
    let file: string;

    /** Render the kubeconfig file, as a host that refreshes a static token does. */
    const render = (token: string) =>
      writeFileSync(
        file,
        [
          'apiVersion: v1',
          'kind: Config',
          'clusters:',
          '- name: one',
          '  cluster: { server: "https://one.example.invalid:6443" }',
          'users:',
          `- name: user-a`,
          `  user: { token: "${token}" }`,
          '- name: user-b',
          '  user: { token: "token-b" }',
          'contexts:',
          '- name: a',
          '  context: { cluster: one, user: user-a }',
          '- name: b',
          '  context: { cluster: one, user: user-b }',
          'current-context: a',
          '',
        ].join('\n')
      );

    const fileProps = (overrides: Partial<SerializableKubeConfigOptions> = {}) =>
      ({
        resource: namespace,
        namespace: 'default',
        deploymentStrategy: 'direct',
        kubeConfigOptions: { kubeconfigPath: file, ...overrides },
      }) as TypeKroResourceProps<Resource>;

    beforeEach(() => {
      directory = mkdtempSync(join(tmpdir(), 'typekro-shared-read-client-'));
      file = join(directory, 'kubeconfig');
      render('token-1');
    });
    afterEach(() => rmSync(directory, { recursive: true, force: true }));

    it('builds a new client once the file is re-rendered with a new token', () => {
      const first = sharedReadClientForTest(fileProps(), 'drift');
      expect(sharedReadClientForTest(fileProps(), 'drift')).toBe(first);

      render('token-2');
      const after = sharedReadClientForTest(fileProps(), 'drift');
      expect(after).not.toBe(first);
      expect(after.kubeConfig.getCurrentUser()?.token).toBe('token-2');
    });

    it('builds a separate client for a server override', () => {
      const plain = sharedReadClientForTest(fileProps(), 'drift');
      const overridden = sharedReadClientForTest(
        fileProps({ server: 'https://two.example.invalid:6443' }),
        'drift'
      );

      expect(overridden).not.toBe(plain);
      expect(overridden.kubeConfig.getCurrentCluster()?.server).toBe(
        'https://two.example.invalid:6443'
      );
      expect(plain.kubeConfig.getCurrentCluster()?.server).toBe('https://one.example.invalid:6443');
    });

    it('builds a separate client for a context override', () => {
      const a = sharedReadClientForTest(fileProps(), 'drift');
      const b = sharedReadClientForTest(fileProps({ context: 'b' }), 'drift');

      expect(b).not.toBe(a);
      expect(b.kubeConfig.getCurrentContext()).toBe('b');
      expect(b.kubeConfig.getCurrentUser()?.token).toBe('token-b');
    });
  });
});

/**
 * The provider's drift checks and identity reads build a fresh client per check, as before, but
 * share API discovery per cluster and context. Discovery runs once per kind, while credentials
 * behave exactly as with a brand-new client: a rotated binding, an exec plugin that mints a new
 * token on every run, or a rewritten token file is used on the very next check.
 */
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import * as http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  clearSharedDiscoveryForTest,
  detectKroResourceIdentityDriftForTest,
  readClientForTest,
} from '../../../src/alchemy/resource-registration.js';
import type {
  SerializableKubeConfigOptions,
  TypeKroResource,
  TypeKroResourceProps,
} from '../../../src/alchemy/types.js';
import type { Enhanced, KubernetesResource } from '../../../src/core/types/kubernetes.js';

type Resource = Enhanced<unknown, unknown>;

const TOKEN_VARIABLE = 'TYPEKRO_SHARED_DISCOVERY_TEST_TOKEN';

const namespace: KubernetesResource = {
  apiVersion: 'v1',
  kind: 'Namespace',
  metadata: { name: 'demo', uid: 'uid-1', resourceVersion: '10' },
  status: { phase: 'Active' },
};

const configMap: KubernetesResource = {
  apiVersion: 'v1',
  kind: 'ConfigMap',
  metadata: { name: 'demo', namespace: 'default', uid: 'uid-2', resourceVersion: '3' },
};

interface FakeApiServer {
  readonly url: string;
  /** Request paths received, in order. */
  readonly paths: string[];
  /** The Authorization header of each request, in order. */
  readonly authorizations: (string | undefined)[];
  /** Authorization headers of the Namespace object reads only. */
  objectAuthorizations(): (string | undefined)[];
  close(): Promise<void>;
}

/**
 * Just enough of an API server: core/v1 discovery and two objects. The first discovery answer
 * lists only Namespace; later answers also list ConfigMap, as after a kind was added.
 */
async function fakeApiServer(
  options: {
    /** The first discovery answer is a 2xx without a usable `resources` array. */
    readonly malformedFirstDiscovery?: { readonly resources: null } | Record<string, never>;
  } = {}
): Promise<FakeApiServer> {
  const paths: string[] = [];
  const authorizations: (string | undefined)[] = [];
  let discoveries = 0;
  const server = http.createServer((req, res) => {
    const path = req.url?.split('?')[0] ?? '';
    paths.push(path);
    authorizations.push(req.headers.authorization);
    const send = (body: unknown) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (path === '/api/v1') {
      discoveries++;
      if (discoveries === 1 && options.malformedFirstDiscovery) {
        send({ kind: 'APIResourceList', groupVersion: 'v1', ...options.malformedFirstDiscovery });
        return;
      }
      send({
        kind: 'APIResourceList',
        groupVersion: 'v1',
        resources: [
          { name: 'namespaces', namespaced: false, kind: 'Namespace', verbs: ['get'] },
          ...(discoveries > 1 && !options.malformedFirstDiscovery
            ? [{ name: 'configmaps', namespaced: true, kind: 'ConfigMap', verbs: ['get'] }]
            : []),
        ],
      });
    } else if (path === '/api/v1/namespaces/demo') {
      send(namespace);
    } else if (path === '/api/v1/namespaces/default/configmaps/demo') {
      send(configMap);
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
    objectAuthorizations: () =>
      authorizations.filter((_, index) => paths[index] === '/api/v1/namespaces/demo'),
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

function propsWith(
  kubeConfigOptions: SerializableKubeConfigOptions
): TypeKroResourceProps<Resource> {
  return {
    resource: namespace,
    namespace: 'default',
    deploymentStrategy: 'direct',
    kubeConfigOptions,
  } as TypeKroResourceProps<Resource>;
}

/** Handler props whose kubeconfig takes its bearer token from {@link TOKEN_VARIABLE}. */
function boundTokenProps(server: string): TypeKroResourceProps<Resource> {
  return propsWith({
    cluster: { name: 'test', server, skipTLSVerify: true },
    user: { name: 'test-user' },
    credentialBindings: { '/user/token': { kind: 'environment', name: TOKEN_VARIABLE } },
  });
}

function outputFor(props: TypeKroResourceProps<Resource>): TypeKroResource<Resource> {
  return {
    ...props,
    deployedResource: namespace,
    ready: true,
    deployedAt: 1,
  } as TypeKroResource<Resource>;
}

async function driftCheck(props: TypeKroResourceProps<Resource>): Promise<void> {
  await expect(
    detectKroResourceIdentityDriftForTest(props, outputFor(props))
  ).resolves.toBeUndefined();
}

let directory: string;
const savedToken = process.env[TOKEN_VARIABLE];
beforeEach(() => {
  clearSharedDiscoveryForTest();
  process.env[TOKEN_VARIABLE] = 'token-1';
  directory = mkdtempSync(join(tmpdir(), 'typekro-shared-discovery-'));
});
afterEach(() => {
  clearSharedDiscoveryForTest();
  if (savedToken === undefined) delete process.env[TOKEN_VARIABLE];
  else process.env[TOKEN_VARIABLE] = savedToken;
  rmSync(directory, { recursive: true, force: true });
});

/** Write a kubeconfig file for `server` whose single user is `userYaml` (indented under `user:`). */
function writeKubeConfig(server: string, userYaml: string[]): string {
  const file = join(directory, 'kubeconfig');
  writeFileSync(
    file,
    [
      'apiVersion: v1',
      'kind: Config',
      'clusters:',
      '- name: test',
      '  cluster:',
      `    server: "${server}"`,
      '    insecure-skip-tls-verify: true',
      'users:',
      '- name: test-user',
      '  user:',
      ...userYaml.map((line) => `    ${line}`),
      'contexts:',
      '- name: test',
      '  context: { cluster: test, user: test-user }',
      'current-context: test',
      '',
    ].join('\n')
  );
  return file;
}

describe('provider reads with shared discovery', () => {
  it('runs API discovery once across repeated drift checks', async () => {
    const server = await fakeApiServer();
    try {
      const props = boundTokenProps(server.url);
      for (let check = 0; check < 3; check++) await driftCheck(props);

      expect(server.paths.filter((path) => path === '/api/v1')).toHaveLength(1);
      expect(server.paths.filter((path) => path === '/api/v1/namespaces/demo')).toHaveLength(3);
    } finally {
      await server.close();
    }
  });

  it('builds a fresh client per check, sharing only discovery', async () => {
    const props = boundTokenProps('https://one.example.invalid:6443');
    const first = readClientForTest(props, 'drift');
    const second = readClientForTest(props, 'drift');

    expect(second.objectApi).not.toBe(first.objectApi);
    expect(second.kubeConfig).not.toBe(first.kubeConfig);
  });

  it('discovers again when a kind is missing from the shared discovery', async () => {
    const server = await fakeApiServer();
    try {
      const props = boundTokenProps(server.url);
      await driftCheck(props); // discovery #1 lists Namespace only
      const live = await readClientForTest(props, 'test').objectApi.read({
        apiVersion: 'v1',
        kind: 'ConfigMap',
        metadata: { name: 'demo', namespace: 'default' },
      });

      expect(live.metadata?.uid).toBe('uid-2');
      expect(server.paths.filter((path) => path === '/api/v1')).toHaveLength(2);
    } finally {
      await server.close();
    }
  });

  for (const [label, malformed] of [
    ['no resources array', {}],
    ['resources: null', { resources: null }],
  ] as const) {
    it(`does not keep a discovery answer with ${label}: the next check asks again`, async () => {
      const server = await fakeApiServer({ malformedFirstDiscovery: malformed });
      try {
        const props = boundTokenProps(server.url);
        // The first check gets the malformed answer and fails: that is an answer, not a stall.
        await expect(
          detectKroResourceIdentityDriftForTest(props, outputFor(props))
        ).rejects.toThrow();
        // The server recovered. The shared discovery must not still hold the malformed entry.
        await driftCheck(props);
        await driftCheck(props);

        expect(server.paths.filter((path) => path === '/api/v1')).toHaveLength(2);
      } finally {
        await server.close();
      }
    });
  }

  it('uses a rotated bound token on the very next check', async () => {
    const server = await fakeApiServer();
    try {
      const props = boundTokenProps(server.url);
      await driftCheck(props);
      process.env[TOKEN_VARIABLE] = 'token-2'; // the host re-rendered the credential
      await driftCheck(props);

      expect(server.objectAuthorizations()).toEqual(['Bearer token-1', 'Bearer token-2']);
    } finally {
      await server.close();
    }
  });

  it('runs an exec plugin with no expiry again for every check, using each new token', async () => {
    const server = await fakeApiServer();
    try {
      const counter = join(directory, 'exec-runs');
      writeFileSync(counter, '');
      // A credential with NO expirationTimestamp: client-node keeps it for the life of the
      // KubeConfig that ran the plugin, so a reused KubeConfig would present exec-1 forever.
      const script = [
        "const fs = require('node:fs');",
        "fs.appendFileSync(process.env.EXEC_COUNTER, 'run\\n');",
        "const runs = fs.readFileSync(process.env.EXEC_COUNTER, 'utf8').trim().split('\\n').length;",
        'process.stdout.write(JSON.stringify({',
        "  apiVersion: 'client.authentication.k8s.io/v1', kind: 'ExecCredential',",
        "  status: { token: 'exec-' + runs },",
        '}));',
      ].join(' ');
      const file = writeKubeConfig(server.url, [
        'exec:',
        '  apiVersion: client.authentication.k8s.io/v1',
        `  command: ${JSON.stringify(process.execPath)}`,
        `  args: ["-e", ${JSON.stringify(script)}]`,
        `  env: [{ name: EXEC_COUNTER, value: ${JSON.stringify(counter)} }]`,
        '  interactiveMode: Never',
      ]);
      const props = propsWith({ kubeconfigPath: file });
      for (let check = 0; check < 3; check++) await driftCheck(props);

      expect(server.objectAuthorizations()).toEqual([
        'Bearer exec-1',
        'Bearer exec-2',
        'Bearer exec-3',
      ]);
      expect(server.paths.filter((path) => path === '/api/v1')).toHaveLength(1);
    } finally {
      await server.close();
    }
  });

  it('reads a rotated token file on the very next check', async () => {
    const server = await fakeApiServer();
    try {
      const tokenFile = join(directory, 'token');
      writeFileSync(tokenFile, 'file-1');
      const props = propsWith({
        kubeconfigPath: writeKubeConfig(server.url, [`token-file: ${JSON.stringify(tokenFile)}`]),
      });
      await driftCheck(props);
      writeFileSync(tokenFile, 'file-2'); // the projected token was rotated
      await driftCheck(props);

      expect(server.objectAuthorizations()).toEqual(['Bearer file-1', 'Bearer file-2']);
    } finally {
      await server.close();
    }
  });
});

# Alchemy Integration

TypeKro integrates with [Alchemy](https://alchemy.run) to deploy your TypeKro resources through Alchemy's declarative, stateful runtime — so they get per-resource state, dependency-ordered deployment, idempotent reconcile, and reverse-topological teardown alongside the rest of your Alchemy-managed infrastructure.

> **Alchemy v2.** This integration targets Alchemy v2 (the Effect-based `2.0.0-beta` line). It is declarative: TypeKro emits resource *declarations*, and your Alchemy runtime materializes them as Alchemy resources. The older v1 imperative model (`graph.deployWithAlchemy(...)`, the `alchemyScope` factory option, the global `alchemy(...)` scope-driven deploy) has been **removed**.

## What is Alchemy?

Alchemy is an infrastructure-as-TypeScript tool with a stateful runtime: it tracks every resource it manages in a state store, deploys them in dependency order, reconciles them idempotently, and tears them down in reverse-topological order. TypeKro's integration represents each TypeKro KRO resource as an Alchemy resource, so a TypeKro deployment becomes a first-class part of an Alchemy stack.

## The v2 model

TypeKro exports a declarative Alchemy v2 integration from `typekro/alchemy`:

- **`KroResource`** — a declarative Alchemy v2 `Resource` representing one TypeKro KRO resource. That single resource can be an RGD (ResourceGraphDefinition), a CR instance, or a direct-mode Kubernetes resource.
- **`kroProvider`** — the Alchemy `Provider` (an Effect `Layer`) that backs `KroResource`. Merge it into your Alchemy runtime's providers.
- **`materializeAlchemyResources(KroResource, declarations)`** — a helper that returns an Effect. Run it *inside* an Alchemy `Stack` body to instantiate a list of declarations as `KroResource`s. It wires each declaration's `dependsOn` into Alchemy `Output` dependencies, so resources deploy in dependency order and direct-mode cross-resource references resolve against their dependencies' live state.
- **`AlchemyResourceDeclaration`** — `{ id: string; props; dependsOn: string[] }`. This is what `toAlchemyResources` returns.

Both `DirectResourceFactory` and `KroResourceFactory` expose:

```typescript
toAlchemyResources(spec, opts?): Promise<AlchemyResourceDeclaration[]>
```

It emits the resource(s) as declarations:

- **KRO mode** → a declaration for each discovered **singleton owner** (its own RGD + CR instance), then the composition's RGD, then its CR instance. The instance `dependsOn` the RGD and any singleton instances, so a deployment with no singletons is just two declarations (RGD + instance), and one that depends on shared singletons emits those first.
- **Direct mode** → one declaration per resolved Kubernetes resource, topologically ordered, with `dependsOn` taken from the resource dependency graph.

The result is the same per-resource state granularity as the old v1 integration — one Alchemy state entry per resource, reverse-topological teardown, idempotent reconcile — but expressed declaratively.

## Canonical Usage

This is the verified pattern (see `test/integration/alchemy/direct-fan-out-e2e.test.ts`):

```typescript
import { Cel, simple, toResourceGraph } from 'typekro';
import { KroResource, kroProvider, materializeAlchemyResources } from 'typekro/alchemy';
// + your Alchemy v2 runtime — its `providers` must include `kroProvider`, plus a state backend.

// 1. Build the factory as usual.
const factory = await graph.factory('direct', { namespace: 'apps', waitForReady: true });

// 2. Emit per-resource declarations (topologically ordered, dependsOn wired).
const decls = await factory.toAlchemyResources(spec);

// 3. Inside an Alchemy Stack body (an Effect generator), with kroProvider in the runtime:
const outputs = yield* materializeAlchemyResources(KroResource, decls);
```

Once deployed, each TypeKro resource is a per-resource entry in Alchemy's state: Alchemy reconciles them idempotently and tears them down in reverse-topological order.

An operation host with short-lived Kubernetes authority may provide
`kroProviderWithHooks({ beforeKubernetesEffect })` in place of `kroProvider`.
For direct resources the callback receives the actual create, patch, replace or
delete target immediately before each API call, plus the stable Alchemy resource
id as callback context, and must return a fresh
create-only or UID/resourceVersion precondition, or `undefined` for a resource
outside the host's guarded scope. A `{ precondition, release }` result holds a
host lock until that API attempt settles, including failure. It runs again for
retries and rollback writes. A delete callback may return
`{ skip: 'already-absent', release }` after proving the target absent; TypeKro
then makes no delete request.
When one stack includes unrelated direct resources, `guardsResource(id)` identifies
the guarded declarations before Alchemy plans an identity replacement. A false
result leaves that resource on its ordinary create-before-delete lifecycle and
does not install the effect hook for it by default. A host that must detect an
unclaimed resource colliding with a claimed Kubernetes identity can set
`observesResource(id)` independently. Returning true attaches the callback to
that direct resource while `guardsResource(id)` still controls replacement
ordering. The callback can return `undefined` for a truly unrelated effect or
reject the collision before the Kubernetes API call. Observation is mandatory
for a guarded resource; `observesResource(id) === false` cannot remove its gate.
An explicit `guardsResource(id) === true` classification requires an effect
authority decision for every mutation. An absent callback or an `undefined`
decision fails before any API write, including hoisted Namespace ownership
creation. Dynamic scope without an explicit classifier and unguarded
observation-only callbacks retain their `undefined` behavior.
Method-style effect callbacks retain the supplied hooks object as their receiver.
The host must ensure every resource requiring admission is a direct declaration;
KRO-mode effects do not pass through this object API. TypeKro refuses an injected
direct deployer or a preflight mutation precondition when this gate is installed.
A direct resource's gated identity change is reconciled as one update: TypeKro
admits and deploys the distinct successor successfully (including requested
readiness) before it authorizes and deletes the incumbent. Rejected successor
admission preserves the incumbent. Failed incumbent deletion leaves both objects;
retry converges against the successor and obtains fresh authority for the old
delete. Output advances only after this operation completes. KRO mode keeps
Alchemy's create-before-delete replacement ordering.

Each durable direct operation records only the concrete external observations it
consumes, using those observations' own iteration bindings. Its dependency ids
match the actual concrete graph, including generated prerequisites inherited
through observations. An unrelated observation never becomes a recovery
requirement for that operation.
The same gate covers create-first hoisted Namespace ownership preparation. A
rejected create leaves an absent Namespace absent and stops reconciliation.
Existing Namespaces are observed for their retained ownership stamp; subsequent
writes under the selected apply policy use fresh authority. Absence itself never
grants ownership. A create conflict
uses the existing read/adopt decision, so a concurrent external Namespace is not
stamped as TypeKro-owned.
A namespace teardown that requires residual PVC
cleanup through a separate CoreV1 API also fails closed until that cleanup has
its own authorized effect path.

### Cross-provider artifact outputs

An experimental semantic plan may reference an output from a non-Kubernetes Alchemy resource with
`artifactOutput(requirementId, output)`. `toAlchemyResources()` keeps that value symbolic and
records the exact requirement and output uses on each declaration. Supply the external resource
handle and its output expressions to `materializeAlchemyResources()`:

```typescript
const build = yield* ContainerBuild('build', buildProps);
const declarations = await factory.toAlchemyResources(spec);

const outputs = yield* materializeAlchemyResources(KroResource, declarations, {
  artifacts: {
    build: {
      resource: build,
      outputs: { image: build.image },
    },
  },
});
```

The external handle becomes a real Alchemy dependency edge for every consuming TypeKro
declaration. Missing requirements or output names fail before provider reconciliation. Outputs
used inside a sensitive value are converted to Effect `Redacted` values before they enter TypeKro
provider props, remain redacted through Alchemy state rehydration, and are unwrapped only while
materializing the Kubernetes apply operation. This works for both direct and KRO factories.
KRO bindings currently accept string outputs because the generated root CRD must declare a stable
SimpleSchema type; direct-mode bindings may carry any JSON-compatible Kubernetes field value. In
KRO mode the resolved string is projected through a reserved field in the root custom resource
spec. Alchemy state remains redacted, but the Kubernetes API object is not a secret store. For
credential material, have the external provider create or identify a Kubernetes Secret and bind a
non-sensitive Secret reference instead of placing raw credential bytes in an artifact output.

The planning DTOs and `artifactOutput()` are experimental. Keep them behind a version-pinned
internal adapter; do not persist or expose `DesiredStatePlan` or artifact DTOs as an application API.

The Alchemy *runtime* itself — how you construct the runtime, which providers and state backend you supply — is part of your own Alchemy v2 setup and is not provided by TypeKro. The only TypeKro requirement is that `kroProvider` is merged into the runtime's providers, and that a state backend is configured. Everything above the `toAlchemyResources` / `materializeAlchemyResources` calls is TypeKro-side and is what this page documents.

## Direct mode: per-resource fan-out

In direct mode, `toAlchemyResources` returns one declaration per resolved Kubernetes resource, ordered so that dependencies come first:

```typescript
import { Cel, simple, toResourceGraph } from 'typekro';
import { KroResource, kroProvider, materializeAlchemyResources } from 'typekro/alchemy';
import { type } from 'arktype';

const graph = toResourceGraph(
  {
    name: 'fanoutapp',
    apiVersion: 'v1alpha1',
    kind: 'FanoutApp',
    spec: type({ name: 'string', image: 'string', replicas: 'number%1' }),
    status: type({ readyReplicas: 'number%1' }),
  },
  (schema) => {
    const deployment = simple.Deployment({
      name: schema.spec.name,
      image: schema.spec.image,
      replicas: schema.spec.replicas,
      id: 'appDeployment',
    });
    return {
      deployment,
      // Reads the Deployment's LIVE status → a genuine cross-resource dependency.
      config: simple.ConfigMap({
        name: Cel.template('%s-cfg', schema.spec.name),
        data: { readyReplicas: Cel.template('%s', deployment.status.readyReplicas) },
        id: 'appConfig',
      }),
    };
  },
  (_schema, resources) => ({ readyReplicas: resources.deployment?.status.readyReplicas })
);

const factory = await graph.factory('direct', { namespace: 'apps', waitForReady: true });

// One declaration per resource; the ConfigMap dependsOn the Deployment.
const decls = await factory.toAlchemyResources({ name: 'fanapp', image: 'nginx', replicas: 1 });

// In the Stack body, with kroProvider in the runtime's providers:
const outputs = yield* materializeAlchemyResources(KroResource, decls);
```

Because the ConfigMap reads the Deployment's live `status.readyReplicas`, its declaration `dependsOn` the Deployment. Alchemy therefore deploys the Deployment first, captures its live status, and only then deploys the ConfigMap — resolving the cross-resource reference against real cluster state.

## Kro mode: RGD + instance (+ singleton owners)

In KRO mode, `toAlchemyResources` returns the composition's RGD and a CR instance that `dependsOn` it — preceded by a declaration for each **singleton owner** the composition depends on (each its own RGD + instance). A composition with no singletons therefore yields exactly two declarations:

```typescript
const factory = await graph.factory('kro', { namespace: 'apps' });

const decls = await factory.toAlchemyResources({ name: 'web', image: 'nginx', replicas: 3 });
// (any singleton owners' RGD + instance come first, deps-first)
// decls[-2] → the composition's RGD
// decls[-1] → its CR instance (dependsOn the RGD + any singleton instances)

const outputs = yield* materializeAlchemyResources(KroResource, decls);
```

Alchemy applies singleton owners and the RGD first, then the instance, and the Kro controller reconciles the rest at runtime — each piece tracked as its own state entry. Singleton owners use deterministic ids, so a singleton shared across compositions is deduplicated to one state entry. Singleton **spec-drift protection** is enforced at reconcile time: deploying a singleton identity whose live spec fingerprint differs from the one being applied fails rather than silently clobbering the shared owner.

### Compositions that own their workload namespace (auto-detected)

A composition that creates and **owns its workload Namespace** as a graph child (typically a bootstrap that installs an operator/Helm release into a namespace it also creates) can't leave that Namespace a graph child while the instance CR lives inside it: KRO deletes graph children — including the Namespace — before clearing the owner CR's finalizer, so a self-owned instance namespace would deadlock on delete.

TypeKro handles this **automatically** — no flag, and **without moving the instance**. When it detects that a composition owns the Namespace its instance would land in, it **hoists that Namespace out of the RGD graph** and emits it as a **sibling** resource created deps-first (outside the graph). The instance CR is placed in the **factory namespace** (never in the owned workload namespace, and `spec.namespace` is not consulted for CR placement). Because the workload namespace is no longer a graph child, deleting the instance can never garbage-collect it, so the finalizer is never stranded. So `toAlchemyResources` returns an **extra leading declaration**: the hoisted workload Namespace. A composition with no singletons therefore yields **three** declarations instead of two:

```typescript
const factory = await bootstrap.factory('kro', { namespace: 'platform' }); // owns its workload namespace

const decls = await factory.toAlchemyResources({ name: 'demo', namespace: 'workloads' });
// decls[0]  → the hoisted workload Namespace `workloads` (owned; empty-gated teardown; see below)
// decls[-2] → the composition's RGD (no longer owns the Namespace as a child)
// decls[-1] → its CR instance, in the FACTORY namespace `platform` (dependsOn the RGD + namespace)
```

Three properties matter:

- **The instance stays in the factory namespace; its alchemy id is the namespace-agnostic kind+name.** The CR is placed in the factory namespace, and its alchemy id is derived from kind+name only (reverting the earlier namespace-hashed id, which would have changed every existing instance's id and let alchemy tear the live CR down on upgrade). ⚠️ **A different k8s factory namespace does NOT automatically give a different alchemy scope.** Within one alchemy stack, two instances collide iff they share this kind+name id — regardless of their k8s namespace. So `analytics/dev` and `analytics/prod` factories expose the **same** alchemy id, and if you materialize both in the **same** alchemy stack the second clobbers the first. To keep same-named instances isolated, **you** must put them in **separate alchemy stacks/scopes** (one app/stage per environment) — the factory does not do this for you.
- **One Alchemy stack per installation is an invariant, not a naming suggestion.** The application layer must map its complete installation identity (for example application, connection, control-plane namespace, instance, and profile) to one distinct Alchemy stack/scope. TypeKro validates declaration identities within one materialization call, but it cannot inspect or allocate the caller's Alchemy stack and therefore cannot enforce isolation across separate calls. Application adapters should reject startup when two installation identities resolve to the same stack key.
- **A deduped, name-keyed singleton.** The hoisted Namespace's declaration id is keyed to the namespace **name** (not the RGD), so N factories/stacks targeting the same workload namespace converge on **one** state entry rather than N fighting copies.
- **Ownership-scoped, empty-gated teardown (create-first ownership).** Ownership is decided **create-first**: at deploy the hoisted Namespace is `CREATE`d with a `typekro.io/created-by-rgd=<rgd>` stamp — a `201` means TypeKro created it (owned); a `409 AlreadyExists` means it pre-existed, so TypeKro **adopts** it and strips the stamp before applying (an adopted namespace is never stamped, so it is never deleted). Alchemy's reverse-topological teardown deletes the instance CR and the RGD first (both `dependsOn` this declaration), then runs the Namespace's delete **last** — an **empty-gated** delete that removes the namespace **only if** it is both owned by this RGD (carries the stamp) **and** empty, and **retains** it if another stack/user still has resources inside it. Because each hoisted Namespace is its **own** Alchemy state entry, a delete that fails or a namespace that is retained is reconciled independently on the next run — teardown does not depend on the CR record surviving. The emitted Namespace also carries GitOps prune-protection: **both** `kustomize.toolkit.fluxcd.io/prune: disabled` (Flux) **and** `argocd.argoproj.io/sync-options: Prune=false,Delete=false` (Argo CD; `Delete=false` survives an Argo Application **deletion**, not merely a sync-prune). For any other GitOps tool, pre-create the workload namespace out-of-band.
- **The generated CRD is LEFT Active for reuse or out-of-band GC.** Both Alchemy and imperative `deleteInstance` retain the composition's generated CRD on normal teardown — the CRD is cluster-scoped, KRO defaults to `allowCRDDeletion=false`, and initiating deletion can leave its apiextensions cleanup finalizer stalled for minutes ([kro#1171](https://github.com/kro-run/kro/issues/1171)). A `Terminating` definition blocks later deployment of the same RGD/kind, whereas an Active definition with zero instances is safely reusable. Garbage-collect a retired kind explicitly only after proving that no RGD or custom resources need it (`kubectl delete crd <plural>.<group>`).

**Every** Namespace is hoisted OUT of the RGD graph — the hoist is **unconditional** (TypeKro never emits a Namespace into RGD YAML; selection is trivially `kind === 'Namespace'`), regardless of whether the composition **owns** it. Ownership does not decide whether a Namespace is hoisted; it only decides **teardown**: an **owned** (created-by-this-RGD) empty Namespace is deleted, while an **adopted/occupied** one is retained. The self-owned-namespace safety guard remains the real protection for the cases hoisting cannot cover: an owned Namespace whose name can't be proven safe (fails closed), and explicitly pinning `instanceNamespace` to a namespace the composition owns — both still throw `UNSAFE_KRO_NAMESPACE_OWNERSHIP`.

## Security: kubeconfig in Alchemy state

`toAlchemyResources` persists enough kubeconfig information for a later state-driven reconcile or delete to reconnect. TypeKro rejects detected static credential bytes in that durable configuration. Ambient factories re-read the default kubeconfig in the operation host, a configured file source persists only its path, and `exec`/`authProvider` configuration can be carried through state when it contains no detected secret-bearing fields, environment values, or common credential arguments.

For file/default-backed client options, TypeKro selects `context` before applying explicit
`server` and `skipTLSVerify` overrides to that context's cluster. Both overrides apply together;
omitting either preserves the selected cluster's loaded value, and other clusters are unchanged.
In particular, `skipTLSVerify: false` enables certificate verification even when the selected
cluster's file entry disables it. The file is still re-read for the provider operation; these
options do not bind that read to an earlier in-memory observation of the file.

An explicit `KubeConfig` containing static fields such as `user.token`, `user.certData`, or `user.keyData` fails before declaration creation unless each field has a named host binding:

```typescript
const factory = graph.factory('direct', {
  namespace: 'default',
  kubeConfig,
  alchemyKubeConfig: {
    credentialBindings: {
      '/user/token': { kind: 'environment', name: 'TYPEKRO_KUBE_TOKEN' },
    },
  },
});
```

Alchemy persists the JSON-pointer path and environment-variable name, not the resolved value. The provider operation resolves `TYPEKRO_KUBE_TOKEN` immediately before constructing the Kubernetes client and fails closed if it is unavailable. To re-read a known source instead, use `alchemyKubeConfig: { source: { kind: 'default' } }` or `{ source: { kind: 'file', path: '/run/secrets/kubeconfig' } }`.

Use a secured Alchemy state backend regardless: state still contains non-secret cluster connection details and the rest of the deployment plan.

> **Upgrade note:** Alchemy state written by older TypeKro releases may already contain inline static kubeconfig credentials. The current provider rejects that legacy state rather than silently continuing to persist or consume it. Before upgrading, reconcile affected declarations with a default/file source or named bindings while the previous release is still available, or destroy them with the previous release. A state-driven delete that has only rejected legacy credentials fails closed; TypeKro will not guess a cluster or copy those bytes into the new contract.

## Request timeouts: `httpTimeouts`

Every Kubernetes request the provider issues is bounded. That covers the calls TypeKro's deployment
engine makes when it applies a resource, and — since the drift check, the safety gates, the
generated-CRD migrations and the finalizer-safe teardown all talk to the cluster themselves — the
calls the provider makes around a deploy as well. A request that never returns (a hung `exec`
credential, a half-open socket, an API server that accepts the connection and never answers) is the
one failure a poll cannot recover from on its own: the `await` never settles, so the loop never
re-checks its deadline and the converge hangs with no error and no log line.

The budget is per verb, taken from the factory's `httpTimeouts` and capped by the deployment
timeout:

```typescript
const factory = graph.factory('kro', {
  namespace: 'default',
  httpTimeouts: {
    default: 30_000, // GET / LIST
    create: 120_000, // POST — may sit behind admission webhooks
    update: 120_000, // PUT / PATCH
    delete: 180_000, // DELETE — may wait on finalizers
    readHedgeDelay: 10_000, // GET / LIST with no response yet: send a second copy
    readBodyIdleHedgeDelay: 5_000, // GET / LIST whose body stopped arriving: send a second copy
  },
});
```

A call that exceeds its budget rejects with a `PollTimeoutError` naming the resource and the method,
so the converge fails fast and points at the stuck object instead of stalling. The same budgets
govern teardown — instance and definition deletion, the empty-gated Namespace delete, and the
cluster inventory behind it.

Under Bun every request opens its own connection, and now and then a fresh connection stalls
before the server answers: the handshake or the request is lost on the way and the read would sit
out its whole budget. So a read (GET or LIST, not a watch) that has no response headers after
`readHedgeDelay` gets a second copy on a new connection. The first copy keeps running and the first
complete response wins; both share the read budget, so the read still settles within `default`. A
slow read costs one duplicate request at most. Writes and deletes are never sent twice. Set
`readHedgeDelay: 0` to turn it off.

A connection can also stall after the server started answering: the headers arrive and the body
never completes. So once a read's headers are in, a body that receives no bytes at all for
`readBodyIdleHedgeDelay` also gets a second copy on a new connection, on the same terms: the first
copy keeps running, the first copy to deliver its complete body wins, the loser's socket is
destroyed, and both share the read budget. Idle means no bytes, not slow: the clock restarts on
every chunk, so a large LIST that keeps arriving is never duplicated. A read sends at most one extra
copy, whichever of the two delays fires first, and none when less than a second (or a tenth of the
read budget, if smaller) is left. Set `readBodyIdleHedgeDelay: 0` to turn this one off;
`readHedgeDelay: 0` alone no longer turns hedging off, so set both delays to `0` for that. A
warning is logged each time a second copy is sent, naming which stall triggered it.

When a request does run out of budget under Bun, the timeout error and a warning log line say where
it stalled, for example `phase=body bytesReceived=1843 elapsedMs=30001 remote=10.0.0.12:443`:

| Phase | Meaning |
|---|---|
| `connect` | The TCP connection was not established. |
| `tls` | Connected, but the TLS handshake did not complete. |
| `request-write` | Connected, but the request was not fully written. |
| `awaiting-headers` | The request was sent and no response headers arrived. |
| `body` | The headers arrived and the body did not complete. |

Bun's `node:http` does not report socket connect events or the peer address, so under Bun every
stall before the headers is reported as `awaiting-headers` and `remote` is `unknown`. The error is
still a `RequestTimeoutError` with the full budget in `timeoutMs`. It is a `TransportTimeoutError`
(exported from `typekro/advanced`, with the `RequestStallDiagnostics` and `RequestPhase` types),
whose `stall` property carries the same fields for code.

The drift check, the terminating-identity wait and the singleton drift check share API discovery
per cluster and context for the life of the process, so each kind is resolved once instead of
before every check. Only discovery is shared: every check still loads the kubeconfig and builds its
own client, so credentials behave exactly as with a brand-new client. A rotated token, an exec
plugin that mints a new token on each run, or a rewritten token file is used on the next check. A
kind missing from the shared discovery is discovered again, a malformed discovery answer is never
kept, and the shared discovery is renewed every 5 minutes.

Two layers can time the same request out: the HTTP client's own socket timer (under Bun) and the
deadline around the call. Both raise a `RequestTimeoutError` — `PollTimeoutError` extends it — so a
caller never has to know which one won.

> **Note on cancellation.** The bound applies to the caller's `await`, not to the socket. Under Bun
> the client also sets an HTTP-level timeout that aborts the request itself; on Node the stock
> `@kubernetes/client-node` client takes no timeout configuration, so the in-flight request (and a
> wedged `exec`-auth subprocess) can outlive the rejection. The durable cure for that failure mode is
> to avoid per-request `exec` auth — use a pre-minted bearer token in the kubeconfig — so no
> credential subprocess is spawned at all.

## Beyond Kubernetes objects: ClickHouseSchema

Not everything a converge has to do is an `apply`. Creating a database, an `S3Queue` table or a
materialized view on a ClickHouse cluster the `clickhouse`/`clickstack` factories deployed is a
statement run against a live server — a converge-time, stateful, ordered operation that belongs in
the same dependency graph as the instance it runs against, ordered after it.

`ClickHouseSchema` is that resource: its own Alchemy v2 resource type
(`TypeKro.ClickHouseSchema`), with its own provider `Layer` to merge alongside `kroProvider`.

```typescript
import { clickHouseSchema, clickHouseSchemaProvider } from 'typekro/alchemy';
```

See [ClickHouse Schema](/api/alchemy/clickhouse-schema) for the props, the idempotence contract,
`onDelete` semantics, the `pods/exec` RBAC requirement, and a full
`makeClickHouseCluster` → `KroResource` → `clickHouseSchema` example.

## Without Alchemy

If you don't need Alchemy's state and lifecycle management, TypeKro deploys standalone — just call the factory directly:

```typescript
const factory = await graph.factory('direct', { namespace: 'default' });
await factory.deploy({ name: 'app', image: 'nginx' });
```

## Next Steps

- [Deployment Modes](/guide/deployment-modes) - Direct vs Kro deployment
- [Custom Integrations](/advanced/custom-integrations) - Create custom factories
- [Examples](/examples/basic-webapp) - See more patterns

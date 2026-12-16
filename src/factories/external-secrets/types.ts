/**
 * External Secrets Operator Types
 *
 * Typed shapes for the `external-secrets.io/v1` `SecretStore`, `ClusterSecretStore` and
 * `ExternalSecret` resources, narrowed to AWS Secrets Manager authenticated through EKS Pod
 * Identity. With Pod Identity the store carries no `auth` section: the controller uses the
 * credentials EKS injects for its own service account. ESO documents that `serviceAccountRef`
 * (JWT auth) cannot be combined with Pod Identity, and static keys are deliberately not offered.
 *
 * The IAM role and its Pod Identity association are created outside TypeKro.
 */

import { type } from 'arktype';
import type { TypeKroChartValue } from '../../core/types/common.js';
import type { HelmReleaseLifecycleOptions } from '../helm/types.js';
import { clusterSecretStoreNamespaces, namespaceName } from './resources/store-conditions.js';

/** A status condition as ESO reports it. */
export interface ExternalSecretsCondition {
  type: string;
  status: 'True' | 'False' | 'Unknown';
  reason?: string;
  message?: string;
  lastTransitionTime?: string;
}

// =============================================================================
// SECRET STORES
// =============================================================================

/** The AWS provider, Pod Identity only: there is no `auth` field. */
export interface AwsPodIdentityProvider {
  service: 'SecretsManager' | 'ParameterStore';
  region: string;
  /** Optional role to assume (`sts:AssumeRole`) after the Pod Identity credentials. */
  role?: string;
  /** External ID passed to `sts:AssumeRole` when assuming `role`. */
  externalID?: string;
  /** Additional roles chained after `role`. */
  additionalRoles?: string[];
  /** Prefix added to every remote key. */
  prefix?: string;
  /** AWS Secrets Manager specific options. */
  secretsManager?: {
    forceDeleteSecret?: boolean;
    recoveryWindowInDays?: number;
  };
}

export interface SecretStoreSpec {
  provider: { aws: AwsPodIdentityProvider };
  /** How often the store re-validates, in seconds. */
  refreshInterval?: number;
  /**
   * ClusterSecretStore only: which namespaces may use the store. `clusterSecretStore` requires at
   * least one condition, each naming namespaces or carrying a non-empty selector. Name patterns
   * (`namespaceRegexes`) need an opt-in, because ESO grants access whenever one matches and
   * `.*` matches every namespace. Declare a composition spec field passed here with
   * `clusterSecretStoreConditions()`.
   */
  conditions?: Array<{
    namespaces?: string[];
    namespaceSelector?: {
      matchLabels?: Record<string, string>;
      matchExpressions?: Array<{ key: string; operator: string; values?: string[] }>;
    };
    namespaceRegexes?: string[];
  }>;
}

export interface SecretStoreStatus {
  conditions?: ExternalSecretsCondition[];
  capabilities?: 'ReadOnly' | 'WriteOnly' | 'ReadWrite';
}

export interface SecretStoreConfig {
  name: string;
  /** Namespaced `SecretStore` only. */
  namespace?: string;
  spec: SecretStoreSpec;
  id?: string;
}

export interface ClusterSecretStoreConfig extends Omit<SecretStoreConfig, 'namespace'> {
  /**
   * Accept concrete conditions that give `namespaceRegexes`. ESO grants a namespace access when
   * any regex of a condition matches it, whatever the condition's other selectors say, so a
   * pattern such as `.*` opens the store to every namespace. @default false
   */
  allowNamespaceRegexes?: boolean;
}

// =============================================================================
// EXTERNAL SECRET
// =============================================================================

/** Shared template shape for `ExternalSecret.spec.target.template` and `PushSecret.spec.template`. */
export interface ExternalSecretTemplate {
  type?: string;
  engineVersion?: 'v2';
  mergePolicy?: 'Replace' | 'Merge';
  metadata?: { labels?: Record<string, string>; annotations?: Record<string, string> };
  data?: Record<string, string>;
  templateFrom?: Array<{
    configMap?: {
      name: string;
      items: Array<{ key: string; templateAs?: 'Values' | 'KeysAndValues' }>;
    };
    secret?: {
      name: string;
      items: Array<{ key: string; templateAs?: 'Values' | 'KeysAndValues' }>;
    };
    literal?: string;
    target?: 'Data' | 'Annotations' | 'Labels';
  }>;
}

/** Optional per-entry source override on `ExternalSecret` `data` / `dataFrom`. */
export interface ExternalSecretSourceRef {
  storeRef?: { name: string; kind?: 'SecretStore' | 'ClusterSecretStore' };
  generatorRef?: { apiVersion?: string; kind: string; name: string };
}

export interface ExternalSecretSpec {
  secretStoreRef?: { name: string; kind?: 'SecretStore' | 'ClusterSecretStore' };
  /**
   * How ESO refreshes the target Secret: `'CreatedOnce'`, `'Periodic'`, or `'OnChange'`.
   */
  refreshPolicy?: 'CreatedOnce' | 'Periodic' | 'OnChange';
  /** For example `'1h'`; `'0'` disables periodic refresh. */
  refreshInterval?: string;
  target?: {
    name?: string;
    creationPolicy?: 'Owner' | 'Orphan' | 'Merge' | 'None';
    deletionPolicy?: 'Delete' | 'Merge' | 'Retain';
    immutable?: boolean;
    template?: ExternalSecretTemplate;
  };
  data?: Array<{
    secretKey: string;
    remoteRef: {
      key: string;
      property?: string;
      version?: string;
      conversionStrategy?: 'Default' | 'Unicode';
      decodingStrategy?: 'Auto' | 'Base64' | 'Base64URL' | 'None';
      metadataPolicy?: 'None' | 'Fetch';
      nullBytePolicy?: 'Ignore' | 'Fail';
    };
    sourceRef?: ExternalSecretSourceRef;
  }>;
  dataFrom?: Array<{
    extract?: {
      key: string;
      property?: string;
      version?: string;
      conversionStrategy?: 'Default' | 'Unicode';
      decodingStrategy?: 'Auto' | 'Base64' | 'Base64URL' | 'None';
      metadataPolicy?: 'None' | 'Fetch';
      nullBytePolicy?: 'Ignore' | 'Fail';
    };
    find?: {
      path?: string;
      name?: { regexp?: string };
      tags?: Record<string, string>;
      conversionStrategy?: 'Default' | 'Unicode';
      decodingStrategy?: 'Auto' | 'Base64' | 'Base64URL' | 'None';
    };
    rewrite?: Array<{
      regexp?: { source: string; target: string };
      transform?: { template: string };
      merge?: {
        into?: string;
        conflictPolicy?: 'Error' | 'Ignore';
        priority?: string[];
        priorityPolicy?: 'Strict' | 'IgnoreNotFound';
      };
    }>;
    sourceRef?: ExternalSecretSourceRef;
  }>;
}

export interface ExternalSecretStatus {
  conditions?: ExternalSecretsCondition[];
  refreshTime?: string;
  syncedResourceVersion?: string;
  binding?: { name?: string };
}

export interface ExternalSecretConfig {
  name: string;
  namespace?: string;
  spec: ExternalSecretSpec;
  id?: string;
}

// =============================================================================
// PUSH SECRET
// =============================================================================

/** Target secret store reference for a `PushSecret`. */
export interface PushSecretStoreRef {
  name?: string;
  kind?: 'SecretStore' | 'ClusterSecretStore';
  labelSelector?: {
    matchLabels?: Record<string, string>;
    matchExpressions?: Array<{ key: string; operator: string; values?: string[] }>;
  };
}

/** Source selector for a `PushSecret` (either a Kubernetes `Secret` or an ESO generator). */
export interface PushSecretSelector {
  secret?: {
    name?: string;
    selector?: {
      matchLabels?: Record<string, string>;
      matchExpressions?: Array<{ key: string; operator: string; values?: string[] }>;
    };
  };
  generatorRef?: {
    apiVersion?: string;
    kind: string;
    name: string;
  };
}

/** Key mapping between a Kubernetes `Secret` and a remote provider secret. */
export interface PushSecretDataMatch {
  secretKey?: string;
  remoteRef: {
    remoteKey: string;
    property?: string;
  };
}

/** Single data rule in `PushSecret.spec.data`. */
export interface PushSecretData {
  conversionStrategy?: 'None' | 'ReverseUnicode';
  match: PushSecretDataMatch;
  metadata?: Record<string, unknown>;
}

/** Specification of an `external-secrets.io/v1alpha1` `PushSecret`. */
export interface PushSecretSpec {
  secretStoreRefs: PushSecretStoreRef[];
  selector: PushSecretSelector;
  data?: PushSecretData[];
  /** Sync interval duration string (for example `'1h'`). */
  refreshInterval?: string;
  /** Whether to overwrite an existing remote secret (`'Replace'`) or preserve it (`'IfNotExists'`). */
  updatePolicy?: 'Replace' | 'IfNotExists';
  /** Whether deleting the `PushSecret` deletes the remote secret (`'Delete'`) or leaves it (`'None'`). */
  deletionPolicy?: 'Delete' | 'None';
  template?: ExternalSecretTemplate;
}

/** Observed status of a `PushSecret`. */
export interface PushSecretStatus {
  conditions?: ExternalSecretsCondition[];
  refreshTime?: string;
  syncedResourceVersion?: string;
  syncedPushSecrets?: Record<string, Record<string, unknown>>;
}

/** Configuration for a `PushSecret` resource. */
export interface PushSecretConfig {
  name: string;
  namespace?: string;
  spec: PushSecretSpec;
  id?: string;
}

// =============================================================================
// HELM
// =============================================================================

export interface ExternalSecretsHelmRepositoryConfig {
  name?: string;
  namespace?: string;
  url?: string;
  interval?: string;
  id?: string;
}

export interface ExternalSecretsHelmReleaseConfig extends HelmReleaseLifecycleOptions {
  name: string;
  namespace?: string;
  targetNamespace?: string;
  version?: string;
  repositoryName?: string;
  repositoryNamespace?: string;
  createNamespace?: boolean;
  values?: TypeKroChartValue<Record<string, unknown>>;
  id?: string;
}

// =============================================================================
// COMPOSITIONS
// =============================================================================

/** Inputs both AWS compositions share: the controller release and the store's provider. */
const externalSecretsAwsControllerFields = {
  name: 'string',
  'namespace?': 'string',
  'version?': 'string',
  region: 'string',
  serviceAccountName: 'string',
  /** Name of the store. Defaults to `name`. */
  'storeName?': 'string',
  /**
   * Extra chart values. They can't override `installCRDs`, `serviceAccount.create` or
   * `serviceAccount.name`: a conflicting value is refused, and the composition's own values are
   * applied last.
   */
  'values?': 'Record<string, unknown>',
} as const;

/**
 * Inputs of `externalSecretsAws`: the controller plus one namespaced `SecretStore` for AWS
 * Secrets Manager in `storeNamespace`. Only ExternalSecrets in that namespace can use the store.
 * `serviceAccountName` is the controller's service account, which an EKS Pod Identity
 * association (created outside TypeKro) binds to an IAM role.
 */
export const ExternalSecretsAwsConfigSchema = type({
  ...externalSecretsAwsControllerFields,
  storeNamespace: namespaceName,
});

export type ExternalSecretsAwsConfig = typeof ExternalSecretsAwsConfigSchema.infer;

/**
 * Inputs of `externalSecretsAwsClusterStore`, the explicit opt-in to cluster-wide access: the
 * controller plus one `ClusterSecretStore` that only the namespaces in `allowedNamespaces` can use.
 */
export const ExternalSecretsAwsClusterStoreConfigSchema = type({
  ...externalSecretsAwsControllerFields,
  /**
   * Namespaces allowed to use the store, by name. At least one is required, so the store is never
   * open to every namespace; the instance schema requires the field and refuses an empty list.
   */
  allowedNamespaces: clusterSecretStoreNamespaces(),
});

export type ExternalSecretsAwsClusterStoreConfig =
  typeof ExternalSecretsAwsClusterStoreConfigSchema.infer;

export const ExternalSecretsAwsStatusSchema = type({
  ready: 'boolean',
  controllerReady: 'boolean',
  storeReady: 'boolean',
});

export type ExternalSecretsAwsStatus = typeof ExternalSecretsAwsStatusSchema.infer;

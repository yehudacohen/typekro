/** ESO PushSecret factory: pushes a Kubernetes Secret to an external secret store. */

import type { Composable, Enhanced } from '../../../core/types/index.js';
import { createResource } from '../../shared.js';
import { EXTERNAL_SECRETS_PUSH_SECRET_API_VERSION } from '../constants.js';
import type { PushSecretConfig, PushSecretSpec, PushSecretStatus } from '../types.js';
import { pushSecretReadinessEvaluator } from './readiness.js';

/**
 * Create a `PushSecret` (`external-secrets.io/v1alpha1`).
 *
 * @example
 * ```typescript
 * const save = pushSecret({
 *   name: 'tls-backup',
 *   namespace: 'gateway',
 *   spec: {
 *     refreshInterval: '1h',
 *     updatePolicy: 'Replace',
 *     deletionPolicy: 'None',
 *     secretStoreRefs: [{ kind: 'SecretStore', name: 'aws-secrets' }],
 *     selector: { secret: { name: 'wildcard-tls' } },
 *     data: [
 *       { match: { secretKey: 'tls.crt', remoteRef: { remoteKey: 'certs/wildcard', property: 'tls.crt' } } },
 *     ],
 *   },
 *   id: 'tlsBackup',
 * });
 * ```
 */
export function pushSecret(
  config: Composable<PushSecretConfig>
): Enhanced<PushSecretSpec, PushSecretStatus> {
  return createResource(
    {
      apiVersion: EXTERNAL_SECRETS_PUSH_SECRET_API_VERSION,
      kind: 'PushSecret',
      metadata: {
        name: config.name,
        ...(config.namespace && { namespace: config.namespace }),
      },
      spec: config.spec,
      ...(config.id && { id: config.id }),
    },
    { scope: 'namespaced' }
  ).withReadinessEvaluator(pushSecretReadinessEvaluator) as Enhanced<
    PushSecretSpec,
    PushSecretStatus
  >;
}

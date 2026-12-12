import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { buildContainer } from '../../../src/core/containers/build.js';
import type { ContainerBuildOptions } from '../../../src/core/containers/registries/types.js';

const PUSHED = `sha256:${'a'.repeat(64)}`;
const PREVIOUS = `sha256:${'b'.repeat(64)}`;
const REPOSITORY = 'registry.example.invalid/fixture';
const TAGGED = `${REPOSITORY}:release`;

/**
 * A fake registry behind a native fake Docker executable. Digest references resolve only for
 * manifests the registry holds; tag reads follow a scripted sequence (its last entry repeats),
 * modelling a registry without read-after-write consistency for tags.
 */
interface RegistryScript {
  /** The digest BuildKit reports in its metadata file; null writes no digest. */
  readonly metadataDigest: string | null;
  /** Manifests the registry serves by digest reference. */
  readonly manifests: readonly string[];
  /** Digest reads answered not-found before the registry serves a held manifest (default 0). */
  readonly digestMissesBeforeServed?: number;
  /** Successive tag reads: a digest, or 'missing' for a positive not-found. */
  readonly tagReads: readonly string[];
}

describe('published image verification', () => {
  let directory = '';
  let originalPath = '';

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'typekro-publish-verify-'));
    originalPath = process.env.PATH ?? '';
    mkdirSync(join(directory, 'context'));
    writeFileSync(join(directory, 'context', 'Dockerfile'), 'FROM scratch\n');
    writeFileSync(
      join(directory, 'docker'),
      `#!/usr/bin/env node
const fs=require('node:fs'), path=require('node:path');
const root=__dirname, args=process.argv.slice(2);
const script=JSON.parse(fs.readFileSync(path.join(root,'registry.json'),'utf8'));
fs.appendFileSync(path.join(root,'log'),JSON.stringify(args)+'\\n');
if(args[0]==='version'){console.log('28.0.0');process.exit(0);}
if(args[0]==='buildx'&&args[1]==='build'){
 const metadata=script.metadataDigest===null?{}:{'containerimage.digest':script.metadataDigest};
 fs.writeFileSync(args[args.indexOf('--metadata-file')+1],JSON.stringify(metadata));process.exit(0);
}
if(args[0]==='buildx'&&args[1]==='imagetools'){
 const reference=args[3], at=reference.indexOf('@');
 if(at>=0){
  const digest=reference.slice(at+1);
  const missPath=path.join(root,'digest-reads'), m=fs.existsSync(missPath)?Number(fs.readFileSync(missPath,'utf8')):0;
  fs.writeFileSync(missPath,String(m+1));
  if(script.manifests.includes(digest)&&m>=(script.digestMissesBeforeServed||0)){console.log(JSON.stringify(digest));process.exit(0);}
  console.error('ERROR: '+reference+': not found');process.exit(1);
 }
 const countPath=path.join(root,'tag-reads'), n=fs.existsSync(countPath)?Number(fs.readFileSync(countPath,'utf8')):0;
 fs.writeFileSync(countPath,String(n+1));
 const read=script.tagReads[Math.min(n,script.tagReads.length-1)];
 if(read==='missing'){console.error('ERROR: '+reference+': manifest unknown: requested tag was not found');process.exit(1);}
 console.log(JSON.stringify(read));process.exit(0);
}
console.error('Unexpected fake Docker command');process.exit(29);
`,
      { mode: 0o700 }
    );
    process.env.PATH = `${directory}:${originalPath}`;
  });

  afterEach(() => {
    process.env.PATH = originalPath;
    rmSync(directory, { recursive: true, force: true });
  });

  interface PublishOptions {
    readonly timeout?: number;
    readonly tagMutability?: 'mutable' | 'immutable';
    readonly existingTagPolicy?: 'replace' | 'adopt';
  }

  function publish(
    script: RegistryScript,
    publishOptions: PublishOptions = {}
  ): ReturnType<typeof buildContainer> {
    writeFileSync(join(directory, 'registry.json'), JSON.stringify(script));
    const { timeout = 5_000, tagMutability, existingTagPolicy = 'replace' } = publishOptions;
    const options: ContainerBuildOptions = {
      context: join(directory, 'context'),
      imageName: 'fixture',
      tag: 'release',
      existingTagPolicy,
      quiet: true,
      timeout,
      registry: {
        type: 'custom',
        handler: {
          async resolveImageUri() {
            return TAGGED;
          },
          async prepare() {
            return {
              remote: true,
              ...(tagMutability ? { tagMutability } : {}),
              async cleanup() {},
            };
          },
        },
      },
    };
    return buildContainer(options);
  }

  function inspectedReferences(): string[] {
    return readFileSync(join(directory, 'log'), 'utf8')
      .trim()
      .split('\n')
      .map((line): unknown => JSON.parse(line))
      .filter(
        (args): args is string[] =>
          Array.isArray(args) && args[0] === 'buildx' && args[1] === 'imagetools'
      )
      .map((args) => args[3] ?? '');
  }

  it('proves a push by its digest when the registry cannot resolve the new tag yet', async () => {
    const result = await publish({
      metadataDigest: PUSHED,
      manifests: [PUSHED],
      tagReads: ['missing'],
    });
    expect(result).toMatchObject({
      imageUri: `${REPOSITORY}@${PUSHED}`,
      taggedImageUri: TAGGED,
      digest: PUSHED,
      pushed: true,
    });
    expect(inspectedReferences()).toEqual([`${REPOSITORY}@${PUSHED}`, TAGGED]);
  });

  it('waits for a replaced mutable tag that still serves its previous manifest', async () => {
    const result = await publish(
      {
        metadataDigest: PUSHED,
        manifests: [PREVIOUS, PUSHED],
        tagReads: [PREVIOUS, PREVIOUS, PUSHED],
      },
      { tagMutability: 'mutable' }
    );
    expect(result.digest).toBe(PUSHED);
    expect(inspectedReferences()).toEqual([`${REPOSITORY}@${PUSHED}`, TAGGED, TAGGED, TAGGED]);
  });

  it('fails when a mutable tag keeps resolving to other content past the operation timeout', async () => {
    await expect(
      publish(
        { metadataDigest: PUSHED, manifests: [PREVIOUS, PUSHED], tagReads: [PREVIOUS] },
        { timeout: 1_000, tagMutability: 'mutable' }
      )
    ).rejects.toMatchObject({ code: 'DIGEST_VERIFICATION_FAILED' });
    expect(
      inspectedReferences().filter((reference) => reference === TAGGED).length
    ).toBeGreaterThan(1);
  });

  it('fails at once when a content-derived tag resolves to other content', async () => {
    // The adoption read finds no tag, the build pushes, and the tag then names another build's content.
    await expect(
      publish(
        { metadataDigest: PUSHED, manifests: [PREVIOUS, PUSHED], tagReads: ['missing', PREVIOUS] },
        { existingTagPolicy: 'adopt' }
      )
    ).rejects.toMatchObject({ code: 'DIGEST_VERIFICATION_FAILED' });
    expect(inspectedReferences()).toEqual([TAGGED, `${REPOSITORY}@${PUSHED}`, TAGGED]);
  });

  it('fails at once when the registry declares the tag immutable and it resolves to other content', async () => {
    await expect(
      publish(
        { metadataDigest: PUSHED, manifests: [PREVIOUS, PUSHED], tagReads: [PREVIOUS] },
        { tagMutability: 'immutable' }
      )
    ).rejects.toMatchObject({ code: 'DIGEST_VERIFICATION_FAILED' });
    expect(inspectedReferences()).toEqual([`${REPOSITORY}@${PUSHED}`, TAGGED]);
  });

  it('re-reads a pushed digest the registry does not serve yet', async () => {
    const result = await publish({
      metadataDigest: PUSHED,
      manifests: [PUSHED],
      digestMissesBeforeServed: 1,
      tagReads: [PUSHED],
    });
    expect(result.digest).toBe(PUSHED);
    expect(inspectedReferences()).toEqual([
      `${REPOSITORY}@${PUSHED}`,
      `${REPOSITORY}@${PUSHED}`,
      TAGGED,
    ]);
  });

  it('fails when the registry never serves the digest BuildKit reported within the timeout', async () => {
    const started = Date.now();
    await expect(
      publish(
        { metadataDigest: PUSHED, manifests: [PREVIOUS], tagReads: [PREVIOUS] },
        { timeout: 1_000 }
      )
    ).rejects.toMatchObject({ code: 'DIGEST_VERIFICATION_FAILED' });
    expect(Date.now() - started).toBeGreaterThanOrEqual(250);
    const references = inspectedReferences();
    expect(references.length).toBeGreaterThan(1);
    expect(references.every((reference) => reference === `${REPOSITORY}@${PUSHED}`)).toBe(true);
  });

  it('fails when BuildKit reports a malformed digest', async () => {
    await expect(
      publish({ metadataDigest: 'sha256:short', manifests: [PUSHED], tagReads: [PUSHED] })
    ).rejects.toMatchObject({ code: 'DIGEST_VERIFICATION_FAILED' });
  });

  it('falls back to the tag when BuildKit reports no digest, and requires it to resolve', async () => {
    const result = await publish({ metadataDigest: null, manifests: [], tagReads: [PUSHED] });
    expect(result.digest).toBe(PUSHED);
    await expect(
      publish({ metadataDigest: null, manifests: [], tagReads: ['missing'] })
    ).rejects.toMatchObject({ code: 'DIGEST_VERIFICATION_FAILED' });
  });
});

import { describe, expect, it } from 'bun:test';
import packageJson from '../../../package.json' with { type: 'json' };
import * as rivet from '../../../src/factories/rivet/index.js';
import * as root from '../../../src/index.js';

describe('typekro/rivet exports', () => {
  it('is a subpath export', () => {
    expect(packageJson.exports['./rivet']).toEqual({
      import: './dist/factories/rivet/index.js',
      types: './dist/factories/rivet/index.d.ts',
    });
    expect(typeof rivet.createRivetControlPlaneResources).toBe('function');
    expect(typeof rivet.buildRivetPartitionProvisionArgs).toBe('function');
    expect(typeof rivet.rivetStorageDiskBudgets).toBe('function');
    expect(typeof rivet.rivetS3ColdStoreDiskCacheBytes).toBe('function');
    expect(rivet.RIVET_DEFAULT_BALANCING_MISSING_WORKER_MS).toBe(600_000);
    expect(rivet.RIVET_DEFAULT_INITIAL_PARTITIONS).toBe(8);
    expect(rivet.RIVET_DEFAULT_BALANCING_PARTITIONS_PER_CORE).toBe(1);
    expect(typeof rivet.rivetControlPlane.toYaml).toBe('function');
    expect(typeof rivet.rivetControlPlaneS3.toYaml).toBe('function');
    expect(typeof rivet.rivetControlPlaneAdminToken.toYaml).toBe('function');
    expect(typeof rivet.RIVET_STARTUP_ORPHAN_GUARD_SCRIPT).toBe('string');
  });

  it('stays out of the root barrel', () => {
    expect(Object.keys(root)).not.toContain('rivet');
    expect(Object.keys(root)).not.toContain('createRivetControlPlaneResources');
    expect(Object.keys(root)).not.toContain('rivetControlPlane');
    expect(Object.keys(root)).not.toContain('rivetControlPlaneS3');
  });
});

import { describe, expect, it } from 'bun:test';
import {
  getPortableReadinessStrategy,
  resolvePortableReadinessStrategy,
} from '../../../src/core/readiness/portable-strategies.js';
import { database, databaseReadinessEvaluator } from '../../../src/factories/cnpg/index.js';

describe('CNPG Database Factory', () => {
  describe('resource creation', () => {
    it('creates a Database resource with minimal config', () => {
      const db = database({
        name: 'app-db',
        spec: {
          name: 'app',
          owner: 'app',
          cluster: { name: 'primary-pg' },
        },
      });

      expect(db.apiVersion).toBe('postgresql.cnpg.io/v1');
      expect(db.kind).toBe('Database');
      expect(db.metadata.name).toBe('app-db');
      expect(db.spec.name).toBe('app');
      expect(db.spec.owner).toBe('app');
      expect(db.spec.cluster.name).toBe('primary-pg');
    });

    it('supports full lifecycle, extensions, and schemas configuration', () => {
      const db = database({
        name: 'analytics-db',
        namespace: 'databases',
        id: 'analyticsDatabase',
        spec: {
          name: 'analytics',
          owner: 'analytics_owner',
          cluster: { name: 'primary-pg' },
          ensure: 'present',
          databaseReclaimPolicy: 'retain',
          encoding: 'UTF8',
          allowConnections: true,
          connectionLimit: 100,
          extensions: [
            { name: 'pg_stat_statements', ensure: 'present' },
            { name: 'uuid-ossp', ensure: 'present', schema: 'public' },
          ],
          schemas: [{ name: 'reporting', ensure: 'present', owner: 'analytics_owner' }],
        },
      });

      expect(db.metadata.namespace).toBe('databases');
      expect(db.spec.ensure).toBe('present');
      expect(db.spec.databaseReclaimPolicy).toBe('retain');
      expect(db.spec.extensions).toHaveLength(2);
      expect(db.spec.schemas?.[0]?.name).toBe('reporting');
    });

    it('supports ensure: absent for declarative database drops', () => {
      const db = database({
        name: 'retired-db',
        namespace: 'databases',
        spec: {
          name: 'retired',
          owner: 'app',
          cluster: { name: 'primary-pg' },
          ensure: 'absent',
          databaseReclaimPolicy: 'delete',
        },
      });

      expect(db.spec.ensure).toBe('absent');
      expect(db.spec.databaseReclaimPolicy).toBe('delete');
    });
  });

  describe('readiness evaluation', () => {
    it('attaches and round-trips a portable readiness evaluator', () => {
      const db = database({
        name: 'app-db',
        spec: { name: 'app', owner: 'app', cluster: { name: 'primary-pg' } },
      });

      expect(db.readinessEvaluator).toBe(databaseReadinessEvaluator);
      const strategy = getPortableReadinessStrategy(databaseReadinessEvaluator);
      expect(strategy).toEqual({
        kind: 'registered',
        id: 'typekro.readiness.cnpg.database',
        revision: '1',
      });
      const restored = resolvePortableReadinessStrategy(structuredClone(strategy!));
      const sample = {
        metadata: { generation: 2 },
        status: { applied: true, observedGeneration: 2 },
      };
      expect(restored?.(sample)).toEqual(databaseReadinessEvaluator(sample));
    });

    it('reports ready only when status.applied is true and observedGeneration is current', () => {
      expect(databaseReadinessEvaluator(null)).toEqual({
        ready: false,
        reason: 'StatusMissing',
        message: 'Database status not available yet',
      });
      expect(databaseReadinessEvaluator({})).toEqual({
        ready: false,
        reason: 'StatusMissing',
        message: 'Database status not available yet',
      });
      expect(
        databaseReadinessEvaluator({
          status: { applied: false, message: 'role "missing" does not exist' },
        })
      ).toEqual({
        ready: false,
        reason: 'NotApplied',
        message: 'role "missing" does not exist',
      });
      expect(
        databaseReadinessEvaluator({
          metadata: { generation: 3 },
          status: { applied: true, observedGeneration: 2 },
        })
      ).toEqual({
        ready: false,
        reason: 'ObservedGenerationStale',
        message: 'Database observed generation 2 is behind desired generation 3',
      });
      expect(
        databaseReadinessEvaluator({
          metadata: { generation: 3 },
          status: { applied: true, observedGeneration: 3 },
        })
      ).toEqual({
        ready: true,
        reason: 'Applied',
        message: 'Database specification applied',
      });
      expect(databaseReadinessEvaluator({ status: { applied: true } })).toEqual({
        ready: true,
        reason: 'Applied',
        message: 'Database specification applied',
      });
    });
  });
});

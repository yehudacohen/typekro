import { describe, expect, it } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RIVET_STARTUP_ORPHAN_GUARD_SCRIPT } from '../../../src/factories/rivet/index.js';

describe('RIVET_STARTUP_ORPHAN_GUARD_SCRIPT', () => {
  it('contains no double-dollar escape artifacts', () => {
    expect(RIVET_STARTUP_ORPHAN_GUARD_SCRIPT).not.toContain('$$');
    expect(RIVET_STARTUP_ORPHAN_GUARD_SCRIPT).toContain('component=rivet-startup-orphan-guard');
  });

  it('prunes ONLY verified pointer:null, storedColdPosition:null, volume_seq:0 stubs and fails open on errors', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'rivet-orphan-guard-'));
    try {
      const fakeEnginePath = join(dir, 'fake-rivet-engine.sh');
      const deleteLogPath = join(dir, 'deletes.log');
      const inspectLogPath = join(dir, 'inspects.log');
      const keyEmpty = Buffer.from(
        '\x15\x10\x02example-ns\x00\x02actors\x00\x02empty-stub\x00',
        'binary'
      ).toString('hex');
      const keyNamed = `${Buffer.from(
        '\x15\x10\x02example-ns\x00\x02actors\x00\x02named-stub\x00',
        'binary'
      ).toString('hex')}:${Buffer.from('meta', 'binary').toString('hex')}`;
      const keyHasPointer = Buffer.from(
        '\x15\x10\x02example-ns\x00\x02actors\x00\x02has-pointer\x00',
        'binary'
      ).toString('hex');
      const keyHasCold = Buffer.from(
        '\x15\x10\x02example-ns\x00\x02actors\x00\x02has-cold\x00',
        'binary'
      ).toString('hex');
      const keyHasSeq = Buffer.from(
        '\x15\x10\x02example-ns\x00\x02actors\x00\x02has-seq\x00',
        'binary'
      ).toString('hex');
      const keyInspectErr = Buffer.from(
        '\x15\x10\x02example-ns\x00\x02actors\x00\x02inspect-err\x00',
        'binary'
      ).toString('hex');
      const incEmpty = 'f8f2a4d6-7d65-4369-8230-57316c578e63';
      const incBytes = '[248, 242, 164, 214, 125, 101, 67, 105, 130, 48, 87, 49, 108, 87, 142, 99]';

      const fakeEngine = `#!/bin/sh
set -u
if [ "\${1:-}" = "storage" ] && [ "\${2:-}" = "volume" ] && [ "\${3:-}" = "inspect" ]; then
  key="\${4:-}"
  printf '%s\\n' "$key" >> "${inspectLogPath}"
  case "$key" in
    "${keyEmpty}"|"${keyNamed}")
      printf 'ts=2026-01-01T00:00:00Z level=info message="starting rivet"\\n'
      printf '{"deleteProgress":{},"incarnations":[{"id":"${incEmpty}","storedColdPosition":null,"replicas":[{"appendedPosition":{"volume_seq":0,"client_epoch":0},"coldPosition":{"volume_seq":0,"client_epoch":0}}]}],"pendingFork":false,"pendingOpen":false,"pointer":null}\\n'
      exit 0
      ;;
    "${keyHasPointer}")
      printf '{"deleteProgress":{},"incarnations":[{"id":"${incEmpty}","storedColdPosition":null,"replicas":[{"appendedPosition":{"volume_seq":0,"client_epoch":0}}]}],"pendingFork":false,"pendingOpen":false,"pointer":{"incarnation":"${incEmpty}"}}\\n'
      exit 0
      ;;
    "${keyHasCold}")
      printf '{"deleteProgress":{},"incarnations":[{"id":"${incEmpty}","storedColdPosition":{"volume_seq":0,"client_epoch":0},"replicas":[{"appendedPosition":{"volume_seq":0,"client_epoch":0}}]}],"pendingFork":false,"pendingOpen":false,"pointer":null}\\n'
      exit 0
      ;;
    "${keyHasSeq}")
      printf '{"deleteProgress":{},"incarnations":[{"id":"${incEmpty}","storedColdPosition":null,"replicas":[{"appendedPosition":{"volume_seq":3,"client_epoch":1}}]}],"pendingFork":false,"pendingOpen":false,"pointer":null}\\n'
      exit 0
      ;;
    "${keyInspectErr}")
      printf 'transient s3 error\\n' >&2
      exit 1
      ;;
  esac
  exit 1
fi
if [ "\${1:-}" = "storage" ] && [ "\${2:-}" = "volume" ] && [ "\${3:-}" = "delete" ]; then
  printf '%s %s\\n' "\${4:-}" "\${5:-}" >> "${deleteLogPath}"
  exit 0
fi

# Emit 8 startup log lines exercising every safety invariant:
# 1) Safe empty stub (should prune once)
printf 'ts=1 level=warn message="volume is blocking storage startup readiness" volume="VolumeLogKey(VolumeLogKey { volume_key: VolumeKey { partition_key: b\\\\"\\\\\\\\x15\\\\\\\\x10\\\\\\\\x02example-ns\\\\\\\\0\\\\\\\\x02actors\\\\\\\\0\\\\\\\\x02empty-stub\\\\\\\\0\\\\", name: None }, volume_incarnation: ${incBytes} })" hot_blocker=target_absent committed="VolumeLogPosition { volume_seq: 0, client_epoch: 0 }" replica_observations="[(WorkerId(a), InSync, VolumeLogPosition { volume_seq: 0, client_epoch: 0 }, VolumeLogPosition { volume_seq: 0, client_epoch: 0 }, false)]" stored_cold=None applied=None\\n'
# 2) Duplicate of safe empty stub (should deduplicate and NOT delete a second time)
printf 'ts=2 level=warn message="volume is blocking storage startup readiness" volume="VolumeLogKey(VolumeLogKey { volume_key: VolumeKey { partition_key: b\\\\"\\\\\\\\x15\\\\\\\\x10\\\\\\\\x02example-ns\\\\\\\\0\\\\\\\\x02actors\\\\\\\\0\\\\\\\\x02empty-stub\\\\\\\\0\\\\", name: None }, volume_incarnation: ${incBytes} })" hot_blocker=target_absent committed="VolumeLogPosition { volume_seq: 0, client_epoch: 0 }" replica_observations="[(WorkerId(a), InSync, VolumeLogPosition { volume_seq: 0, client_epoch: 0 }, VolumeLogPosition { volume_seq: 0, client_epoch: 0 }, false)]" stored_cold=None applied=None\\n'
# 3) Safe named empty stub (should encode partition_key:name hex and prune once)
printf 'ts=3 level=warn message="volume is blocking storage startup readiness" volume="VolumeLogKey(VolumeLogKey { volume_key: VolumeKey { partition_key: b\\\\"\\\\\\\\x15\\\\\\\\x10\\\\\\\\x02example-ns\\\\\\\\0\\\\\\\\x02actors\\\\\\\\0\\\\\\\\x02named-stub\\\\\\\\0\\\\", name: Some(b\\\\"meta\\\\") }, volume_incarnation: ${incBytes} })" hot_blocker=target_absent committed="VolumeLogPosition { volume_seq: 0, client_epoch: 0 }" replica_observations="[(WorkerId(a), InSync, VolumeLogPosition { volume_seq: 0, client_epoch: 0 }, VolumeLogPosition { volume_seq: 0, client_epoch: 0 }, false)]" stored_cold=None applied=None\\n'
# 4) Non-null pointer in inspect (MUST NOT delete)
printf 'ts=4 level=warn message="volume is blocking storage startup readiness" volume="VolumeLogKey(VolumeLogKey { volume_key: VolumeKey { partition_key: b\\\\"\\\\\\\\x15\\\\\\\\x10\\\\\\\\x02example-ns\\\\\\\\0\\\\\\\\x02actors\\\\\\\\0\\\\\\\\x02has-pointer\\\\\\\\0\\\\", name: None }, volume_incarnation: ${incBytes} })" hot_blocker=target_absent committed="VolumeLogPosition { volume_seq: 0, client_epoch: 0 }" replica_observations="[(WorkerId(a), InSync, VolumeLogPosition { volume_seq: 0, client_epoch: 0 }, VolumeLogPosition { volume_seq: 0, client_epoch: 0 }, false)]" stored_cold=None applied=None\\n'
# 5) Non-null storedColdPosition in inspect (MUST NOT delete)
printf 'ts=5 level=warn message="volume is blocking storage startup readiness" volume="VolumeLogKey(VolumeLogKey { volume_key: VolumeKey { partition_key: b\\\\"\\\\\\\\x15\\\\\\\\x10\\\\\\\\x02example-ns\\\\\\\\0\\\\\\\\x02actors\\\\\\\\0\\\\\\\\x02has-cold\\\\\\\\0\\\\", name: None }, volume_incarnation: ${incBytes} })" hot_blocker=target_absent committed="VolumeLogPosition { volume_seq: 0, client_epoch: 0 }" replica_observations="[(WorkerId(a), InSync, VolumeLogPosition { volume_seq: 0, client_epoch: 0 }, VolumeLogPosition { volume_seq: 0, client_epoch: 0 }, false)]" stored_cold=None applied=None\\n'
# 6) volume_seq > 0 in inspect (MUST NOT delete)
printf 'ts=6 level=warn message="volume is blocking storage startup readiness" volume="VolumeLogKey(VolumeLogKey { volume_key: VolumeKey { partition_key: b\\\\"\\\\\\\\x15\\\\\\\\x10\\\\\\\\x02example-ns\\\\\\\\0\\\\\\\\x02actors\\\\\\\\0\\\\\\\\x02has-seq\\\\\\\\0\\\\", name: None }, volume_incarnation: ${incBytes} })" hot_blocker=target_absent committed="VolumeLogPosition { volume_seq: 0, client_epoch: 0 }" replica_observations="[(WorkerId(a), InSync, VolumeLogPosition { volume_seq: 0, client_epoch: 0 }, VolumeLogPosition { volume_seq: 0, client_epoch: 0 }, false)]" stored_cold=None applied=None\\n'
# 7) Transient inspect error (MUST fail open and NOT delete)
printf 'ts=7 level=warn message="volume is blocking storage startup readiness" volume="VolumeLogKey(VolumeLogKey { volume_key: VolumeKey { partition_key: b\\\\"\\\\\\\\x15\\\\\\\\x10\\\\\\\\x02example-ns\\\\\\\\0\\\\\\\\x02actors\\\\\\\\0\\\\\\\\x02inspect-err\\\\\\\\0\\\\", name: None }, volume_incarnation: ${incBytes} })" hot_blocker=target_absent committed="VolumeLogPosition { volume_seq: 0, client_epoch: 0 }" replica_observations="[(WorkerId(a), InSync, VolumeLogPosition { volume_seq: 0, client_epoch: 0 }, VolumeLogPosition { volume_seq: 0, client_epoch: 0 }, false)]" stored_cold=None applied=None\\n'
# 8) Non-zero replica volume_seq directly in log line (MUST NOT even inspect or delete)
printf 'ts=8 level=warn message="volume is blocking storage startup readiness" volume="VolumeLogKey(VolumeLogKey { volume_key: VolumeKey { partition_key: b\\\\"\\\\\\\\x15\\\\\\\\x10\\\\\\\\x02example-ns\\\\\\\\0\\\\\\\\x02actors\\\\\\\\0\\\\\\\\x02log-nonzero\\\\\\\\0\\\\", name: None }, volume_incarnation: ${incBytes} })" hot_blocker=target_absent committed="VolumeLogPosition { volume_seq: 0, client_epoch: 0 }" replica_observations="[(WorkerId(a), InSync, VolumeLogPosition { volume_seq: 2, client_epoch: 0 }, VolumeLogPosition { volume_seq: 0, client_epoch: 0 }, false)]" stored_cold=None applied=None\\n'
exit 0
`;
      await writeFile(fakeEnginePath, fakeEngine, 'utf8');
      await chmod(fakeEnginePath, 0o755);

      const stdout = execFileSync('/bin/sh', ['-c', RIVET_STARTUP_ORPHAN_GUARD_SCRIPT], {
        encoding: 'utf8',
        env: {
          ...process.env,
          RIVET_ENGINE_BIN: fakeEnginePath,
          RIVET_READY_URL: 'http://127.0.0.1:1/never-ready',
          RIVET_STARTUP_GUARD_DIR: dir,
        },
        timeout: 15_000,
      });

      const deletes = (await readFile(deleteLogPath, 'utf8')).trim().split('\n').filter(Boolean);
      const inspects = (await readFile(inspectLogPath, 'utf8')).trim().split('\n').filter(Boolean);

      expect(deletes).toEqual([`${keyEmpty} ${incEmpty}`, `${keyNamed} ${incEmpty}`]);
      expect(inspects).toEqual([
        keyEmpty,
        keyNamed,
        keyHasPointer,
        keyHasCold,
        keyHasSeq,
        keyInspectErr,
      ]);
      expect(stdout).toContain(
        `component=rivet-startup-orphan-guard message="pruning verified empty volume_seq=0 stub" volume_key=${keyEmpty} incarnation=${incEmpty}`
      );
      expect(stdout).toContain(
        `component=rivet-startup-orphan-guard message="pruning verified empty volume_seq=0 stub" volume_key=${keyNamed} incarnation=${incEmpty}`
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('unsets empty RIVET__STORAGE__COLD_STORE__DISK_CACHE_BYTES while preserving non-empty values', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'rivet-cache-env-'));
    try {
      const fakeEnginePath = join(dir, 'echo-cache-env.sh');
      await writeFile(
        fakeEnginePath,
        '#!/bin/sh\nif [ "${RIVET__STORAGE__COLD_STORE__DISK_CACHE_BYTES+x}" = "x" ]; then printf "SET:%s\\n" "$RIVET__STORAGE__COLD_STORE__DISK_CACHE_BYTES"; else printf "UNSET\\n"; fi\n',
        'utf8'
      );
      await chmod(fakeEnginePath, 0o755);

      const whenEmpty = execFileSync('/bin/sh', ['-c', RIVET_STARTUP_ORPHAN_GUARD_SCRIPT], {
        encoding: 'utf8',
        env: {
          ...process.env,
          RIVET_ENGINE_BIN: fakeEnginePath,
          RIVET_READY_URL: 'http://127.0.0.1:1/never-ready',
          RIVET_STARTUP_GUARD_DIR: dir,
          RIVET__STORAGE__COLD_STORE__DISK_CACHE_BYTES: '',
        },
        timeout: 15_000,
      }).trim();
      expect(whenEmpty).toBe('UNSET');

      const whenSet = execFileSync('/bin/sh', ['-c', RIVET_STARTUP_ORPHAN_GUARD_SCRIPT], {
        encoding: 'utf8',
        env: {
          ...process.env,
          RIVET_ENGINE_BIN: fakeEnginePath,
          RIVET_READY_URL: 'http://127.0.0.1:1/never-ready',
          RIVET_STARTUP_GUARD_DIR: dir,
          RIVET__STORAGE__COLD_STORE__DISK_CACHE_BYTES: '12884901888',
        },
        timeout: 15_000,
      }).trim();
      expect(whenSet).toBe('SET:12884901888');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

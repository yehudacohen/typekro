// Rivet engine control-plane factory constants.
//
// Verified against self-hosted Rivet engine 3.1.3 (Pegboard & DepotConfig with
// deny_unknown_fields) and Rivet's Kubernetes self-hosting guidelines.

/** Pinned default Rivet engine container image (multi-arch digest). */
export const RIVET_DEFAULT_ENGINE_IMAGE =
  'docker.io/rivetdev/engine:3.1.3@sha256:b8c5a9baa498978777835076bd22121b9242995ccebc8cdac0cc10d7802a56a0';

/** Pinned default curl container image for namespace and pool bootstrap Jobs. */
export const RIVET_DEFAULT_CURL_IMAGE =
  'curlimages/curl:8.11.1@sha256:c1fe1679c34d9784c1b0d1e5f62ac0a79fca01fb6377cdd33e90473c6f9f9a69';

/** Official self-hosted Rivet Kubernetes graceful shutdown budget (seconds). */
export const RIVET_DEFAULT_TERMINATION_GRACE_PERIOD_SECONDS = 660;

/** Default per-replica Rivet log shard disk budget (512 MiB, sized for a 5Gi PVC). */
export const RIVET_DEFAULT_LOG_SHARD_MAX_DISK_BYTES = 512 * 1024 * 1024;

/** Default per-replica Rivet retained log-shard payload budget (128 MiB). */
export const RIVET_DEFAULT_LOG_SHARD_MAX_RETAINED_PAYLOAD_BYTES = 128 * 1024 * 1024;

/** Default per-replica Rivet cold store disk cache budget (256 MiB, sized for a 5Gi PVC). */
export const RIVET_DEFAULT_COLD_STORE_DISK_CACHE_BYTES = 256 * 1024 * 1024;

// Well above the typical 2-3 minute block-storage detach/reattach and node-boot
// window so the tablet balancer does not prematurely evict replicas during a
// rolling node replacement or transient host restart.

/** Default missing-worker grace period before tablet rebalancing evicts a worker (10m). */
export const RIVET_DEFAULT_BALANCING_MISSING_WORKER_MS = 600_000;

// Economical fresh multi-replica cluster partition count: 8 partitions yields 4x lower
// baseline S3 cold-store request volume than 32 while distributing load across 3+ replicas.
// Existing clusters keep their existing manifest partition count untouched.

/** Default initial partition count when provisioning a fresh multi-replica cluster. */
export const RIVET_DEFAULT_INITIAL_PARTITIONS = 8;

/** Default per-core partition cap for Rivet's automatic tablet balancer. */
export const RIVET_DEFAULT_BALANCING_PARTITIONS_PER_CORE = 1;

// Strictly below `system-cluster-critical` (2,000,000,000) so it never preempts
// CoreDNS/Karpenter/CSI controllers, while preempting ordinary priority-0
// stateless pods off a volume-pinned AZ node during restarts.

/** Default Kubernetes PriorityClass name for stateful Rivet engine pods. */
export const RIVET_DEFAULT_PRIORITY_CLASS_NAME = 'rivet-platform-stateful';

/** Default Kubernetes PriorityClass value (below `system-cluster-critical`). */
export const RIVET_DEFAULT_PRIORITY_CLASS_VALUE = 1_000_000;

/** Container and Service port for the Rivet HTTP API. */
export const RIVET_API_PORT = 6420;

/** Container and headless Service port for inter-engine peer traffic. */
export const RIVET_PEER_PORT = 6421;

/** Per-instance block-storage volume name holding `storage.log_directory`. */
export const RIVET_LOG_VOLUME_NAME = 'log';

/** Container mount path for `RIVET__STORAGE__LOG_DIRECTORY`. */
export const RIVET_LOG_DIRECTORY = '/var/lib/rivet';

/** Common Rivet runner pool name for actors. */
export const RIVET_DEFAULT_ACTORS_POOL = 'actors';

/** Common Rivet runner pool name for event processing. */
export const RIVET_DEFAULT_EVENTS_POOL = 'events';

/** Common Rivet runner pool name for workflows. */
export const RIVET_DEFAULT_WORKFLOW_POOL = 'workflows';

/** Common Rivet runner pool name for scheduled tasks. */
export const RIVET_DEFAULT_SCHEDULES_POOL = 'schedules';

// After an engine restart, simultaneous runner reconnects can trigger storage
// overload refusals. Rivet's 100 ms default retry hint causes tight reconnect
// livelocks under load; a 3 s hint lets clients back off cleanly while leaving
// every other storage setting at Rivet's default.

/** Log-shard overload retry backoff hint to prevent reconnect storms after restart. */
export const RIVET_STORAGE_OVERLOAD_RETRY = [
  { name: 'RIVET__STORAGE__LOG_SHARD__OVERLOAD_RETRY_AFTER_MS', value: '3000' },
] as const;

// Verified against rivet-engine Pegboard config (deny_unknown_fields):
// after an engine restart every node reconnects at once, and storage refuses
// node registrations past 256 in flight (`command_capacity`) with a fixed
// 100 ms hint, so the fleet retries in a tight loop. Admitting at most 20
// connects a second (burst 40) sheds the rest before storage, with a 2 s hint
// each node waits one to two times, so a few hundred nodes re-register within
// seconds and never fill the registration window.

/** Pegboard runner-connect admission rate limits to smooth post-restart reconnect storms. */
export const RIVET_NODE_CONNECT_ADMISSION_DEFAULTS = [
  { name: 'RIVET__PEGBOARD__NODE_CONNECT_ADMISSIONS_PER_SECOND', value: '20' },
  { name: 'RIVET__PEGBOARD__NODE_CONNECT_ADMISSION_BURST', value: '40' },
  { name: 'RIVET__PEGBOARD__NODE_CONNECT_RETRY_AFTER_MS', value: '2000' },
] as const;

// Only for file-system object storage, which shares the instance's disk with the
// log shards and cold cache: bound depot event/heartbeat retention, release idle
// log-shard payloads, and keep compaction out of the disk cache so compacted
// objects do not exhaust the volume. With S3 the engine sizes its own disk use
// from free space (Rivet keeps 10% and at least 4 GiB free).

/** Bounded retention and disk-cache settings for single-node file-system object storage. */
export const RIVET_STORAGE_RETENTION_DEFAULTS = [
  { name: 'RIVET__STORAGE__EVENTS__RETAINED_ROWS', value: '50000' },
  { name: 'RIVET__STORAGE__HEARTBEAT_GC__RETENTION_MS', value: '3600000' },
  { name: 'RIVET__STORAGE__LOG_SHARD__RELEASE_IDLE_PAYLOADS_AFTER_MS', value: '300000' },
  { name: 'RIVET__STORAGE__COLD_STORE__DISK_CACHE_ON_COMPACTION', value: 'false' },
] as const;

// Verified against rivet-engine 3.1.3's DepotConfig (deny_unknown_fields):
// when backed by object storage (S3), Rivet's default cold-store settings flush
// tiny L0 SSTs every few seconds across all partitions and compact every 4 L0s,
// driving excessive PUT/GET/LIST request churn. Coalescing cold flushes over
// 5 m / 8 MiB (must satisfy write_to_cold_after_ms * 1.1 < stop_timeout_ms,
// whose default is 480 s), raising L0 compaction thresholds to 24 SSTs,
// caching flushed and compacted SSTs in the local cold-store disk cache,
// refreshing manifests every 60 s, capping auto-balancing at 1 partition per
// core, and raising background cold-read concurrency to 16 cuts S3 API churn
// substantially while keeping hot reads local and speeding up catch-up.
// Keep memtable_flush_throttle_ms at 30 s: stop-readiness tiering flushes at
// most 1,024 records per throttle window, so keeping 30 s lets multi-batch
// blocked drains complete comfortably inside the 480 s stop timeout while
// write_to_cold_after_ms / write_to_cold_above_bytes govern steady-state S3
// coalescing.

/** Coalesced cold-store flush, compaction, local caching, and catch-up defaults for S3 storage. */
export const RIVET_S3_COLD_STORE_DEFAULTS = [
  { name: 'RIVET__STORAGE__WRITE_TO_COLD_AFTER_MS', value: '300000' },
  { name: 'RIVET__STORAGE__WRITE_TO_COLD_ABOVE_BYTES', value: '8388608' },
  { name: 'RIVET__STORAGE__FLUSH_PIGGYBACK_MIN_BYTES', value: '1048576' },
  { name: 'RIVET__STORAGE__MEMTABLE_FLUSH_THROTTLE_MS', value: '30000' },
  { name: 'RIVET__STORAGE__COLD_STORE__L0_MAX_SSTS', value: '24' },
  { name: 'RIVET__STORAGE__COLD_STORE__COMPACTED_SST_BYTES', value: '67108864' },
  { name: 'RIVET__STORAGE__COLD_STORE__UNFLUSHED_BUDGET_BYTES', value: '67108864' },
  { name: 'RIVET__STORAGE__COLD_STORE__DISK_CACHE_ON_FLUSH', value: 'true' },
  { name: 'RIVET__STORAGE__COLD_STORE__DISK_CACHE_ON_COMPACTION', value: 'true' },
  { name: 'RIVET__STORAGE__MANIFEST_REFRESH_MS', value: '60000' },
  { name: 'RIVET__STORAGE__MAX_BACKGROUND_COLD_READS', value: '16' },
] as const;

// Non-destructive startup orphan guard for self-hosted Rivet engines.
//
// When a multi-replica cluster suffers overlapping preemptions, a newly created
// volume can leave an empty unbootstrapped WAL stub (`pointer: null`,
// `storedColdPosition: null`, every replica `volume_seq == 0`) that blocks
// storage startup readiness (`hot_blocker=target_absent`).
//
// This wrapper:
// - Forwards stdout/stderr and SIGTERM/SIGINT cleanly to `rivet-engine`,
//   waiting for graceful shutdown completion before exiting.
// - Watches startup logs ONLY until `/ready` returns HTTP 200, then hands off
//   the pipe directly to `exec cat` with zero steady-state logic.
// - Before pruning any stub, independently double-checks authoritative cluster
//   state via `rivet-engine storage volume inspect <KEY>` and requires ALL of:
//   `pointer == null`, `pendingFork == false`, `pendingOpen == false`,
//   matching incarnation present with `storedColdPosition == null`, and every
//   `volume_seq` / `client_epoch` field equal to `0`.
// - Never touches PVCs or local disk files, and always fails open to normal
//   `rivet-engine` startup if `jq` or the inspect/delete CLI is unavailable or
//   encounters a transient object-store/peer error.

/** Non-destructive `/bin/sh` startup wrapper that prunes verified empty `volume_seq=0` WAL stubs. */
export const RIVET_STARTUP_ORPHAN_GUARD_SCRIPT = String.raw`set -u
if [ -z "${'$'}{RIVET__STORAGE__COLD_STORE__DISK_CACHE_BYTES:-}" ]; then
  unset RIVET__STORAGE__COLD_STORE__DISK_CACHE_BYTES
fi
RIVET_ENGINE_BIN="${'$'}{RIVET_ENGINE_BIN:-rivet-engine}"
RIVET_READY_URL="${'$'}{RIVET_READY_URL:-http://127.0.0.1:6420/ready}"

if ! command -v jq >/dev/null 2>&1; then
  exec "$RIVET_ENGINE_BIN" "$@"
fi

WORK_DIR="${'$'}{RIVET_STARTUP_GUARD_DIR:-/tmp}"
PIPE="$WORK_DIR/rivet-engine.pipe"
SEEN_FILE="$WORK_DIR/rivet-orphan-seen"
rm -f "$PIPE" "$SEEN_FILE"
if ! mkfifo "$PIPE" 2>/dev/null; then
  exec "$RIVET_ENGINE_BIN" "$@"
fi
: > "$SEEN_FILE"

JQ_EXTRACT='
def hex2:
  ["0","1","2","3","4","5","6","7","8","9","a","b","c","d","e","f"] as $h
  | ($h[(. / 16 | floor)] + $h[. % 16]);
def decode_rust_bytes:
  def step:
    if length == 0 then ""
    elif startswith("\\x") and length >= 4 then (.[2:4] | ascii_downcase) + (.[4:] | step)
    elif startswith("\\0") then "00" + (.[2:] | step)
    elif startswith("\\n") then "0a" + (.[2:] | step)
    elif startswith("\\r") then "0d" + (.[2:] | step)
    elif startswith("\\t") then "09" + (.[2:] | step)
    elif startswith("\\\\") then "5c" + (.[2:] | step)
    elif startswith("\\\"") then "22" + (.[2:] | step)
    elif startswith("\\\u0027") then "27" + (.[2:] | step)
    else (.[0:1] | explode[0] | hex2) + (.[1:] | step)
    end;
  step;
(capture("volume=(?<v>\"(?:[^\"\\\\]|\\\\.)*\")") | .v | fromjson) as $vol
| ($vol | capture("partition_key: b\"(?<pk>(?:[^\"\\\\]|\\\\.)*)\", name: (?<nm>None|Some\\(b\"(?:[^\"\\\\]|\\\\.)*\"\\)) \\}, volume_incarnation: \\[(?<inc>[0-9, ]+)\\]")) as $m
| ($m.pk | decode_rust_bytes) as $pk_hex
| (if $m.nm == "None" then "" else ($m.nm | capture("^Some\\(b\"(?<n>(?:[^\"\\\\]|\\\\.)*)\"\\)$") | ":" + (.n | decode_rust_bytes)) end) as $nm_hex
| ($m.inc | split(",") | map(gsub("^\\s+|\\s+$"; "") | tonumber) | select(length == 16 and all(. >= 0 and . <= 255))) as $bytes
| ($bytes | map(hex2) | join("")) as $inc_hex
| ($inc_hex | "\(.[0:8])-\(.[8:12])-\(.[12:16])-\(.[16:20])-\(.[20:32])") as $inc_uuid
| ($bytes | map(tostring) | join(",")) as $inc_csv
| "\($pk_hex)\($nm_hex)\t\($inc_uuid)\t\($inc_csv)"
'

JQ_SAFE_TO_PRUNE='
.pointer == null
and (.pendingFork // false) == false
and (.pendingOpen // false) == false
and (.incarnations | type == "array" and length > 0)
and (
  [ .incarnations[] | select(
      ((.id // .volumeIncarnation // .incarnation // "")
        | if type == "string" then ascii_downcase | gsub("-"; "")
          elif type == "array" then map(tostring) | join(",")
          else "" end) as $cand
      | ($cand == ($inc | ascii_downcase | gsub("-"; "")) or $cand == $inc_csv)
    )
  ] as $matched
  | ($matched | length) > 0
  and (
    $matched | all(
      (.storedColdPosition // null) == null
      and (
        [ .. | objects | to_entries[] | select(
            .key == "volume_seq"
            or .key == "volumeSeq"
            or .key == "knownCommittedVolumeSeq"
            or .key == "known_committed_volume_seq"
            or .key == "client_epoch"
            or .key == "clientEpoch"
          ) | .value
        ] | all(. == 0 or . == null)
      )
    )
  )
)
'

check_ready() {
  if command -v curl >/dev/null 2>&1; then
    curl -fsS --max-time 2 "$RIVET_READY_URL" >/dev/null 2>&1 && return 0
  fi
  if command -v wget >/dev/null 2>&1; then
    wget -q -T 2 -O /dev/null "$RIVET_READY_URL" >/dev/null 2>&1 && return 0
  fi
  return 1
}

try_prune_empty_stub() {
  line="$1"
  case "$line" in
    *'message="volume is blocking storage startup readiness"'*'hot_blocker=target_absent'*'committed="VolumeLogPosition { volume_seq: 0, client_epoch: 0 }"'*'stored_cold=None'*'applied=None'*) ;;
    *) return 0 ;;
  esac
  if printf '%s\n' "$line" | grep -qE 'volume_seq: [1-9]|client_epoch: [1-9]'; then
    return 0
  fi
  parsed=$(printf '%s\n' "$line" | jq -R -r "$JQ_EXTRACT" 2>/dev/null) || return 0
  [ -n "$parsed" ] || return 0
  vol_addr=$(printf '%s' "$parsed" | cut -f1)
  inc_uuid=$(printf '%s' "$parsed" | cut -f2)
  inc_csv=$(printf '%s' "$parsed" | cut -f3)
  [ -n "$vol_addr" ] && [ -n "$inc_uuid" ] || return 0
  entry="${'$'}{vol_addr}|${'$'}{inc_uuid}"
  if grep -Fqx "$entry" "$SEEN_FILE" 2>/dev/null; then
    return 0
  fi
  printf '%s\n' "$entry" >> "$SEEN_FILE"
  inspect_raw=$("$RIVET_ENGINE_BIN" storage volume inspect "$vol_addr" 2>/dev/null) || return 0
  inspect_json=$(printf '%s\n' "$inspect_raw" | sed -n '/^{/,$p')
  [ -n "$inspect_json" ] || return 0
  if printf '%s\n' "$inspect_json" | jq -e --arg inc "$inc_uuid" --arg inc_csv "$inc_csv" "$JQ_SAFE_TO_PRUNE" >/dev/null 2>&1; then
    printf 'level=warn component=rivet-startup-orphan-guard message="pruning verified empty volume_seq=0 stub" volume_key=%s incarnation=%s\n' "$vol_addr" "$inc_uuid"
    "$RIVET_ENGINE_BIN" storage volume delete "$vol_addr" "$inc_uuid" >/dev/null 2>&1 || true
  fi
}

"$RIVET_ENGINE_BIN" "$@" >"$PIPE" 2>&1 &
ENGINE_PID=$!

(
  last_ready_check=0
  while IFS= read -r line; do
    printf '%s\n' "$line"
    case "$line" in
      *'message="volume is blocking storage startup readiness"'*)
        try_prune_empty_stub "$line" || true
        ;;
    esac
    now=$(date +%s 2>/dev/null || echo 0)
    if [ $((now - last_ready_check)) -ge 10 ]; then
      last_ready_check="$now"
      if check_ready; then
        exec cat
      fi
    fi
  done
) <"$PIPE" &
WATCH_PID=$!

trap 'kill -TERM "$ENGINE_PID" 2>/dev/null || true' TERM
trap 'kill -INT "$ENGINE_PID" 2>/dev/null || true' INT

STATUS=0
while true; do
  if wait "$ENGINE_PID"; then
    STATUS=0
  else
    STATUS=$?
  fi
  if ! kill -0 "$ENGINE_PID" 2>/dev/null; then
    break
  fi
done

wait "$WATCH_PID" 2>/dev/null || true
rm -f "$PIPE" "$SEEN_FILE"
exit "$STATUS"`;

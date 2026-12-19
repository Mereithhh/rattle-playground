#!/usr/bin/env bash
set -euo pipefail

# Export immutable read-only Rattle toolchain + precompiled stdlib artifacts
# into /opt/rattle-ro/ and benchmark a cold proof/build invocation.
#
# Usage:
#   RATTLE_SRC=/srv/rattle RO_DIR=/opt/rattle-ro ./infra/export-ro-artifacts.sh

RATTLE_SRC="${RATTLE_SRC:-/srv/rattle}"
RO_DIR="${RO_DIR:-/opt/rattle-ro}"
STAGING_DIR="$(mktemp -d /tmp/rattle-ro-staging.XXXXXX)"
trap 'rm -rf "$STAGING_DIR"' EXIT

echo "[1/5] Checking source checkout at ${RATTLE_SRC}"
if [[ ! -d "$RATTLE_SRC" ]]; then
  echo "ERROR: RATTLE_SRC directory does not exist: ${RATTLE_SRC}" >&2
  exit 1
fi

COMMIT="$(git -C "$RATTLE_SRC" rev-parse --short HEAD 2>/dev/null || echo unknown)"
echo "      Rattle commit: ${COMMIT}"

mkdir -p "${STAGING_DIR}/bin" "${STAGING_DIR}/stdlib" "${STAGING_DIR}/proofs" "${STAGING_DIR}/meta"

echo "[2/5] Copying bootstrapped compiler & antt binaries"
for bin in rattle antt antt-lsp; do
  if [[ -x "${RATTLE_SRC}/bazel-bin/${bin}" ]]; then
    install -m 0555 "${RATTLE_SRC}/bazel-bin/${bin}" "${STAGING_DIR}/bin/${bin}"
  elif [[ -x "${RATTLE_SRC}/target/release/${bin}" ]]; then
    install -m 0555 "${RATTLE_SRC}/target/release/${bin}" "${STAGING_DIR}/bin/${bin}"
  elif command -v "$bin" >/dev/null 2>&1; then
    install -m 0555 "$(command -v "$bin")" "${STAGING_DIR}/bin/${bin}"
  else
    echo "WARN: binary '${bin}' not found in bazel-bin, target/release, or PATH" >&2
  fi
done

echo "[3/5] Collecting precompiled stdlib (.rti/.rts/.rlib/.contracts/.theorem)"
STDLIB_LIBS=(core os access heap global alloc std)
for lib in "${STDLIB_LIBS[@]}"; do
  find "${RATTLE_SRC}" -maxdepth 5 \
    \( -name "${lib}.rti" -o -name "${lib}.rts" -o -name "${lib}.contracts" -o -name "${lib}.theorem" -o -name "lib${lib}.a" -o -name "lib${lib}.rlib" \) \
    -exec cp -pn {} "${STAGING_DIR}/stdlib/" \; 2>/dev/null || true
done

if [[ -d "${RATTLE_SRC}/rattle/stdlib" ]]; then
  cp -rn "${RATTLE_SRC}/rattle/stdlib/." "${STAGING_DIR}/stdlib/" 2>/dev/null || true
fi

if [[ -d "${RATTLE_SRC}/x86-model" ]]; then
  mkdir -p "${STAGING_DIR}/x86-model"
  cp -rn "${RATTLE_SRC}/x86-model/." "${STAGING_DIR}/x86-model/" 2>/dev/null || true
fi

cat > "${STAGING_DIR}/meta/manifest.json" <<EOF
{
  "rattle_commit": "${COMMIT}",
  "exported_at_utc": "$(date -u +%Y-%m-%dT%H:%M:%SZ)",
  "stdlib_libs": ["core", "os", "access", "heap", "global", "alloc", "std"]
}
EOF

echo "[4/5] Installing immutable bundle atomically into ${RO_DIR}"
sudo mkdir -p "$(dirname "$RO_DIR")"
if [[ -d "$RO_DIR" ]]; then
  sudo mv "$RO_DIR" "${RO_DIR}.bak.$(date +%s)"
fi
sudo mv "$STAGING_DIR" "$RO_DIR"
sudo chown -R root:root "$RO_DIR"
sudo chmod -R a=rX,u-w,g-w,o-w "$RO_DIR"

echo "[5/5] Benchmarking direct rattle invocation"
BENCH_DIR="$(mktemp -d /tmp/rattle-bench.XXXXXX)"
trap 'rm -rf "$BENCH_DIR"' EXIT
cat > "${BENCH_DIR}/main.rt" <<'EOF'
#[total]
fn max(a: i32, b: i32) -> i32
  ensures { result >= a && result >= b }
{
  if a >= b { a } else { b }
}
fn main() {
  let _ = max(3, 7);
}
EOF

if [[ -x "${RO_DIR}/bin/rattle" ]]; then
  echo "  -> Benchmarking --unproved build..."
  /usr/bin/time -f "     elapsed=%es max_rss=%MKB" \
    "${RO_DIR}/bin/rattle" build --unproved --out "${BENCH_DIR}/app" "${BENCH_DIR}/main.rt" || true
  echo "  -> Checking contracts/typing/theorem/verdict subcommands..."
  /usr/bin/time -f "     elapsed=%es max_rss=%MKB" \
    "${RO_DIR}/bin/rattle" check "${BENCH_DIR}/main.rt" || true
else
  echo "  -> Skipping benchmark (no ${RO_DIR}/bin/rattle present yet)"
fi

echo "Done. Read-only bundle ready at ${RO_DIR} (commit=${COMMIT})."

#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SERVICE_ROOT="${SUPPORTFLOW_SERVICE_ROOT:-$REPO_ROOT/.local/services}"

PG_PORT="${PG_PORT:-5432}"
REDIS_PORT="${REDIS_PORT:-6379}"
POSTGRES_ADMIN_USER="${POSTGRES_ADMIN_USER:-postgres}"
POSTGRES_DB="${POSTGRES_DB:-supportflow}"

SMOKE_TABLE="_supportflow_smoke"
SMOKE_KEY="supportflow:smoke"
SMOKE_VALUE="hello"

ROOTFS="$SERVICE_ROOT/root"
PG_BIN="$ROOTFS/usr/lib/postgresql/16/bin"

export PATH="$PG_BIN:$ROOTFS/usr/bin:${PATH:-}"
export LD_LIBRARY_PATH="$ROOTFS/usr/lib/x86_64-linux-gnu:$ROOTFS/lib/x86_64-linux-gnu:${LD_LIBRARY_PATH:-}"

PSQL_BIN="$(command -v psql || true)"
REDIS_CLI_BIN="$(command -v redis-cli || true)"
if [[ -x "$ROOTFS/usr/bin/redis-cli" ]]; then
  REDIS_CLI_BIN="$ROOTFS/usr/bin/redis-cli"
fi
if [[ -z "$PSQL_BIN" || -z "$REDIS_CLI_BIN" ]]; then
  echo "psql and redis-cli are needed. Run scripts/dev-services.sh start first." >&2
  exit 1
fi

db_query() {
  "$PSQL_BIN" -h 127.0.0.1 -p "$PG_PORT" -U "$POSTGRES_ADMIN_USER" -d "$POSTGRES_DB" \
    -v ON_ERROR_STOP=1 "$@"
}

redis_command() {
  "$REDIS_CLI_BIN" -h 127.0.0.1 -p "$REDIS_PORT" "$@"
}

cleanup() {
  local status=$?
  set +e
  local failed=0

  if ! db_query -c "DROP TABLE IF EXISTS $SMOKE_TABLE;" >/dev/null; then
    bash "$REPO_ROOT/scripts/dev-services.sh" start >/dev/null 2>&1
    if ! db_query -c "DROP TABLE IF EXISTS $SMOKE_TABLE;" >/dev/null; then
      echo "Failed to remove $SMOKE_TABLE" >&2
      failed=1
    fi
  fi

  if ! redis_command DEL "$SMOKE_KEY" >/dev/null; then
    bash "$REPO_ROOT/scripts/dev-services.sh" start >/dev/null 2>&1
    if ! redis_command DEL "$SMOKE_KEY" >/dev/null; then
      echo "Failed to remove $SMOKE_KEY" >&2
      failed=1
    fi
  fi

  if [[ "$status" -eq 0 && "$failed" -ne 0 ]]; then
    status=1
  fi
  exit "$status"
}
trap cleanup EXIT

db_query -c "CREATE TABLE IF NOT EXISTS $SMOKE_TABLE (id integer PRIMARY KEY, value text NOT NULL);"
db_query -c "INSERT INTO $SMOKE_TABLE (id, value) VALUES (1, '$SMOKE_VALUE') ON CONFLICT (id) DO UPDATE SET value = excluded.value;"
redis_command SET "$SMOKE_KEY" "$SMOKE_VALUE" >/dev/null

bash "$REPO_ROOT/scripts/dev-services.sh" stop >/dev/null
bash "$REPO_ROOT/scripts/dev-services.sh" start >/dev/null

row="$(db_query -tAc "SELECT value FROM $SMOKE_TABLE WHERE id = 1;")"
echo "database row: $row"
test "$row" = "$SMOKE_VALUE"

key="$(redis_command GET "$SMOKE_KEY")"
echo "redis key: $key"
test "$key" = "$SMOKE_VALUE"

#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SERVICE_ROOT="${SUPPORTFLOW_SERVICE_ROOT:-$REPO_ROOT/.local/services}"

MAILPIT_VERSION="1.35.1"

PG_PORT="${PG_PORT:-5432}"
REDIS_PORT="${REDIS_PORT:-6379}"
MAILPIT_SMTP_PORT="${MAILPIT_SMTP_PORT:-1025}"
MAILPIT_HTTP_PORT="${MAILPIT_HTTP_PORT:-8025}"

POSTGRES_USER="${POSTGRES_USER:-supportflow}"
POSTGRES_PASSWORD="${POSTGRES_PASSWORD:-supportflow}"
POSTGRES_DB="${POSTGRES_DB:-supportflow}"

PGDATA="$SERVICE_ROOT/pgdata"
REDIS_DATA="$SERVICE_ROOT/redis-data"
MAILPIT_DIR="$SERVICE_ROOT/mailpit"
ROOTFS="$SERVICE_ROOT/root"
DEBS="$SERVICE_ROOT/debs"
RUN_DIR="$SERVICE_ROOT/run"
LOG_DIR="$SERVICE_ROOT/logs"

PG_BIN="$ROOTFS/usr/lib/postgresql/16/bin"

export PATH="$PG_BIN:$ROOTFS/usr/bin:${PATH:-}"
export LD_LIBRARY_PATH="$ROOTFS/usr/lib/x86_64-linux-gnu:$ROOTFS/lib/x86_64-linux-gnu:${LD_LIBRARY_PATH:-}"

MAILPIT_URL="https://github.com/axllent/mailpit/releases/download/v1.35.1/mailpit-linux-amd64.tar.gz"
MAILPIT_SHA256="f4c0d62fcb32faa9747037990dc7667a255224055c9ed482511448fd85e94e20"

mkdir -p "$SERVICE_ROOT" "$DEBS" "$ROOTFS" "$PGDATA" "$REDIS_DATA" "$MAILPIT_DIR" "$RUN_DIR" "$LOG_DIR"

# Pinned Ubuntu packages (noble / 24.04). Version and SHA-256 must match.
DEB_LIST=(
  "http://archive.ubuntu.com/ubuntu/pool/main/p/postgresql-16/libpq5_16.16-0ubuntu0.24.04.1_amd64.deb|d6277585db71a9e280b94129cd391df0f983c2dbc970da7c845e8f81e4cd6fe3"
  "http://archive.ubuntu.com/ubuntu/pool/main/p/postgresql-16/postgresql-client-16_16.16-0ubuntu0.24.04.1_amd64.deb|035f46ef7c74e717ee1136f6483640ddd7295b516086d5c1df9bf5f840044587"
  "http://archive.ubuntu.com/ubuntu/pool/main/p/postgresql-16/postgresql-16_16.16-0ubuntu0.24.04.1_amd64.deb|bf1f4e1f6b755ce4da092cfb0abe4ff997d3e72083f8232b6eaa1e20b1ad792c"
  "http://archive.ubuntu.com/ubuntu/pool/main/j/jemalloc/libjemalloc2_5.3.0-2build1_amd64.deb|0cccf7701765b5a633b964ed551c2bd1c074cad17daea8fa20a4e9cad0adb5a8"
  "http://archive.ubuntu.com/ubuntu/pool/universe/libl/liblzf/liblzf1_3.6-4_amd64.deb|253182d4718271565d6c24125f27dd93da56fce34b34d8226615cb3553bbe73f"
  "http://security.ubuntu.com/ubuntu/pool/universe/r/redis/redis-server_7.0.15-1ubuntu0.24.04.6_amd64.deb|41b76c870a2c473d93c8e9215a741304b759685a62f0a0049a31dfa4e3f7813c"
  "http://security.ubuntu.com/ubuntu/pool/universe/r/redis/redis-tools_7.0.15-1ubuntu0.24.04.6_amd64.deb|1fd4e4b5f1c458a25f36f5e129ac27c23a6c9f9aa0ade820468e79c694edd941"
)

download_debs() {
  for entry in "${DEB_LIST[@]}"; do
    url="${entry%%|*}"
    expected="${entry##*|}"
    file="$DEBS/$(basename "$url")"
    if [[ ! -f "$file" ]]; then
      echo "Downloading $(basename "$url")"
      curl -fsSL -o "$file" "$url"
    fi
    actual="$(sha256sum "$file" | awk '{print $1}')"
    if [[ "$actual" != "$expected" ]]; then
      echo "Checksum mismatch for $file" >&2
      echo "expected $expected" >&2
      echo "actual   $actual" >&2
      exit 1
    fi
  done
  for deb in "$DEBS"/*.deb; do
    dpkg-deb -x "$deb" "$ROOTFS"
  done
}

install_mailpit() {
  if [[ -x "$MAILPIT_DIR/mailpit" ]]; then
    return
  fi
  echo "Downloading Mailpit $MAILPIT_VERSION"
  curl -fsSL -o "$MAILPIT_DIR/mailpit.tar.gz" "$MAILPIT_URL"
  actual="$(sha256sum "$MAILPIT_DIR/mailpit.tar.gz" | awk '{print $1}')"
  if [[ "$actual" != "$MAILPIT_SHA256" ]]; then
    echo "Checksum mismatch for mailpit archive" >&2
    exit 1
  fi
  tar -xzf "$MAILPIT_DIR/mailpit.tar.gz" -C "$MAILPIT_DIR"
  chmod +x "$MAILPIT_DIR/mailpit"
}

init_postgres() {
  if [[ -f "$PGDATA/PG_VERSION" ]]; then
    return
  fi
  echo "Initializing PostgreSQL cluster"
  "$PG_BIN/initdb" -U postgres -D "$PGDATA" --encoding=UTF8 --locale=C >/dev/null
  cat > "$PGDATA/pg_hba.conf" <<'EOF'
local   all             all                                     trust
host    all             all             127.0.0.1/32            trust
host    all             all             ::1/128                 trust
local   replication     all                                     trust
host    replication     all             127.0.0.1/32            trust
host    replication     all             ::1/128                 trust
EOF
}

setup_postgres() {
  for i in $(seq 1 30); do
    if "$PG_BIN/pg_isready" -h 127.0.0.1 -p "$PG_PORT" >/dev/null 2>&1; then
      break
    fi
    sleep 1
  done
  "$PG_BIN/psql" -h 127.0.0.1 -p "$PG_PORT" -U postgres -d postgres -v ON_ERROR_STOP=1 <<SQL
DO \$\$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = '$POSTGRES_USER') THEN
    CREATE ROLE $POSTGRES_USER LOGIN PASSWORD '$POSTGRES_PASSWORD';
  ELSE
    ALTER ROLE $POSTGRES_USER WITH LOGIN PASSWORD '$POSTGRES_PASSWORD';
  END IF;
END \$\$;
SELECT 'CREATE DATABASE $POSTGRES_DB OWNER $POSTGRES_USER'
WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = '$POSTGRES_DB')\gexec
ALTER DATABASE $POSTGRES_DB OWNER TO $POSTGRES_USER;
SQL
}

pg_running() {
  [[ -f "$PGDATA/postmaster.pid" ]] && "$PG_BIN/pg_ctl" -D "$PGDATA" status >/dev/null 2>&1
}

redis_running() {
  "$ROOTFS/usr/bin/redis-cli" -h 127.0.0.1 -p "$REDIS_PORT" ping >/dev/null 2>&1
}

mailpit_running() {
  [[ -f "$RUN_DIR/mailpit.pid" ]] && kill -0 "$(cat "$RUN_DIR/mailpit.pid")" 2>/dev/null
}

start_postgres() {
  if ! pg_running; then
    init_postgres
    "$PG_BIN/pg_ctl" -D "$PGDATA" -l "$LOG_DIR/postgres.log" \
      -o "-p $PG_PORT -h 127.0.0.1 -k $SERVICE_ROOT" start >/dev/null
  fi
  setup_postgres
}

start_redis() {
  if redis_running; then
    return
  fi
  "$ROOTFS/usr/bin/redis-server" \
    --port "$REDIS_PORT" \
    --bind 127.0.0.1 \
    --dir "$REDIS_DATA" \
    --appendonly yes \
    --maxmemory-policy noeviction \
    --daemonize yes \
    --pidfile "$RUN_DIR/redis.pid" \
    --logfile "$LOG_DIR/redis.log" \
    --unixsocket "$SERVICE_ROOT/redis.sock" >/dev/null
  for i in $(seq 1 30); do
    if redis_running; then
      break
    fi
    sleep 1
  done
}

start_mailpit() {
  if mailpit_running; then
    return
  fi
  nohup "$MAILPIT_DIR/mailpit" \
    --smtp "127.0.0.1:$MAILPIT_SMTP_PORT" \
    --listen "127.0.0.1:$MAILPIT_HTTP_PORT" \
    --database "$MAILPIT_DIR/mailpit.db" \
    >"$LOG_DIR/mailpit.log" 2>&1 &
  echo $! >"$RUN_DIR/mailpit.pid"
  for i in $(seq 1 30); do
    if curl -fsS "http://127.0.0.1:$MAILPIT_HTTP_PORT/readyz" >/dev/null 2>&1; then
      break
    fi
    sleep 1
  done
}

stop_postgres() {
  if pg_running; then
    "$PG_BIN/pg_ctl" -D "$PGDATA" -m fast stop >/dev/null 2>&1 || true
  fi
  rm -f "$PGDATA/postmaster.pid"
}

stop_redis() {
  if redis_running; then
    "$ROOTFS/usr/bin/redis-cli" -h 127.0.0.1 -p "$REDIS_PORT" shutdown nosave >/dev/null 2>&1 || true
  fi
  if [[ -f "$RUN_DIR/redis.pid" ]] && kill -0 "$(cat "$RUN_DIR/redis.pid")" 2>/dev/null; then
    kill "$(cat "$RUN_DIR/redis.pid")" 2>/dev/null || true
  fi
  rm -f "$RUN_DIR/redis.pid"
}

stop_mailpit() {
  if [[ -f "$RUN_DIR/mailpit.pid" ]] && kill -0 "$(cat "$RUN_DIR/mailpit.pid")" 2>/dev/null; then
    kill "$(cat "$RUN_DIR/mailpit.pid")" 2>/dev/null || true
  fi
  rm -f "$RUN_DIR/mailpit.pid"
}

cmd="${1:-}"
case "$cmd" in
  install)
    download_debs
    install_mailpit
    init_postgres
    echo "Installed native services into $SERVICE_ROOT"
    ;;
  start)
    if [[ ! -x "$PG_BIN/pg_ctl" ]]; then
      echo "Services not installed. Run: $0 install" >&2
      exit 1
    fi
    start_postgres
    start_redis
    start_mailpit
    echo "Services started."
    echo "  PostgreSQL: 127.0.0.1:$PG_PORT"
    echo "  Redis:      127.0.0.1:$REDIS_PORT"
    echo "  Mailpit:    SMTP 127.0.0.1:$MAILPIT_SMTP_PORT, UI http://127.0.0.1:$MAILPIT_HTTP_PORT"
    ;;
  stop)
    stop_mailpit
    stop_redis
    stop_postgres
    echo "Services stopped."
    ;;
  reset)
    read -r -p "This will DELETE all native service data in $SERVICE_ROOT. Continue? (y/N) " answer
    if [[ "$answer" != "y" && "$answer" != "Y" ]]; then
      echo "Aborted."
      exit 1
    fi
    stop_mailpit
    stop_redis
    stop_postgres
    rm -rf "$PGDATA" "$REDIS_DATA" "$MAILPIT_DIR/mailpit.db" "$MAILPIT_DIR/mailpit.db-shm" "$MAILPIT_DIR/mailpit.db-wal" "$RUN_DIR" "$LOG_DIR"
    mkdir -p "$PGDATA" "$REDIS_DATA" "$RUN_DIR" "$LOG_DIR"
    download_debs
    install_mailpit
    init_postgres
    echo "Native service data reset."
    ;;
  status)
    if pg_running; then echo "PostgreSQL: running"; else echo "PostgreSQL: stopped"; fi
    if redis_running; then echo "Redis: running"; else echo "Redis: stopped"; fi
    if mailpit_running; then echo "Mailpit: running"; else echo "Mailpit: stopped"; fi
    ;;
  *)
    echo "Usage: $0 {install|start|stop|reset|status}" >&2
    exit 1
    ;;
esac

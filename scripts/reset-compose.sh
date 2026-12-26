#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
COMPOSE_FILE="$REPO_ROOT/infra/compose/dev.yml"

read -r -p "This will stop the Compose services and DELETE their named volumes. Continue? (y/N) " answer
if [[ "$answer" != "y" && "$answer" != "Y" ]]; then
  echo "Aborted."
  exit 1
fi

docker compose -f "$COMPOSE_FILE" down -v --remove-orphans
echo "Compose services stopped and volumes removed."

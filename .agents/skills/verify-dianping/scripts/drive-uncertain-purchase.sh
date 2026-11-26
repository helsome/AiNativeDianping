#!/usr/bin/env bash
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$SCRIPT_DIR/lib.sh"
require_command node
resolve_run_dir "${1:-}"
load_metadata
proxy_name="${COMPOSE_PROJECT}-bridge-fault-proxy"
proxy_created=false
bridge_changed=false
on_exit() {
  local code=$?
  trap - EXIT
  if [[ "$bridge_changed" = true ]]; then
    if ! compose up -d --no-build --force-recreate ai-service > "$RUN_DIR/bridge-restoration.txt" 2>&1; then code=1; fi
    if ! (wait_for_health ai-service) >> "$RUN_DIR/bridge-restoration.txt" 2>&1; then code=1; fi
  fi
  if [[ "$proxy_created" = true ]]; then
    docker --context "$DOCKER_CONTEXT" logs "$proxy_name" > "$RUN_DIR/bridge-fault-proxy.txt" 2>&1 || code=1
    docker --context "$DOCKER_CONTEXT" rm -f "$proxy_name" >> "$RUN_DIR/bridge-restoration.txt" 2>&1 || code=1
  fi
  record_exit driveUncertainPurchase "$code"
  exit "$code"
}
trap on_exit EXIT
if docker --context "$DOCKER_CONTEXT" container inspect "$proxy_name" >/dev/null 2>&1; then
  fail 'fault proxy name already exists; refusing to replace it'
fi
network="$(docker --context "$DOCKER_CONTEXT" network ls --filter "label=com.docker.compose.project=$COMPOSE_PROJECT" --format '{{.Name}}')"
[[ -n "$network" && "$network" != *$'\n'* ]] || fail 'expected exactly one dedicated verification network'
ai_container="$(compose ps -q ai-service)"
[[ -n "$ai_container" ]] || fail 'AI service is not running'
image="$(docker --context "$DOCKER_CONTEXT" container inspect --format '{{.Image}}' "$ai_container")"
proxy_source="$(node -e '
  const fs = require("node:fs");
  const source = fs.readFileSync(process.argv[1], "utf8");
  if (source.startsWith("%TSD-Header-###%")) throw new Error("proxy source is a TSD placeholder");
  process.stdout.write(source);
' "$SCRIPT_DIR/bridge-fault-proxy.mjs")"
docker --context "$DOCKER_CONTEXT" run -d --name "$proxy_name" \
  --label "com.docker.compose.project=$COMPOSE_PROJECT" \
  --label 'com.docker.compose.service=verification-bridge-proxy' \
  --network "$network" --network-alias verification-bridge-proxy \
  --entrypoint node "$image" --input-type=module --eval "$proxy_source" > "$RUN_DIR/bridge-fault-container.txt"
proxy_created=true
for _ in {1..30}; do
  if docker --context "$DOCKER_CONTEXT" logs "$proxy_name" 2>&1 | rg -q 'fault_proxy_ready'; then break; fi
  sleep 1
done
docker --context "$DOCKER_CONTEXT" logs "$proxy_name" 2>&1 | rg -q 'fault_proxy_ready' || fail 'fault proxy did not become ready'
bridge_changed=true
compose -f "$SCRIPT_DIR/bridge-fault.override.yml" up -d --no-build --force-recreate ai-service > "$RUN_DIR/bridge-fault-start.txt" 2>&1
wait_for_health ai-service >> "$RUN_DIR/bridge-fault-start.txt" 2>&1
node "$SCRIPT_DIR/drive-uncertain-purchase.mjs" "$RUN_DIR"

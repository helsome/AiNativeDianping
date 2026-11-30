#!/usr/bin/env bash
set -euo pipefail
ISSUE28_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
VERIFY_DIR="$ISSUE28_DIR/../../../.agents/skills/verify-dianping/scripts"
source "$VERIFY_DIR/lib.sh"
resolve_run_dir "${1:-}"
load_metadata
proxy_name="${COMPOSE_PROJECT}-order-action-proxy"
proxy_created=false
bridge_changed=false

finish() {
  local code=$?
  trap - EXIT
  if [[ "$bridge_changed" = true ]]; then
    if ! compose up -d --no-build --force-recreate ai-service > "$RUN_DIR/issue28-bridge-restore.txt" 2>&1; then code=1; fi
    if ! (wait_for_health ai-service) >> "$RUN_DIR/issue28-bridge-restore.txt" 2>&1; then code=1; fi
  fi
  if [[ "$proxy_created" = true ]]; then
    docker --context "$DOCKER_CONTEXT" logs "$proxy_name" > "$RUN_DIR/issue28-proxy.txt" 2>&1 || code=1
    [[ "$(rg -c '^refund_request=' "$RUN_DIR/issue28-proxy.txt" || true)" = '2' ]] || code=1
    rg -qx 'fault=second_refund_response_dropped_after_java' "$RUN_DIR/issue28-proxy.txt" || code=1
    docker --context "$DOCKER_CONTEXT" rm -f "$proxy_name" >> "$RUN_DIR/issue28-bridge-restore.txt" 2>&1 || code=1
  fi
  record_exit driveIssue28 "$code"
  exit "$code"
}
trap finish EXIT

if docker --context "$DOCKER_CONTEXT" container inspect "$proxy_name" >/dev/null 2>&1; then
  fail 'Issue 28 proxy already exists'
fi
network="$(docker --context "$DOCKER_CONTEXT" network ls --filter "label=com.docker.compose.project=$COMPOSE_PROJECT" --format '{{.Name}}')"
[[ -n "$network" && "$network" != *$'\n'* ]] || fail 'expected one dedicated network'
ai_container="$(compose ps -q ai-service)"
[[ -n "$ai_container" ]] || fail 'AI service is not running'
image="$(docker --context "$DOCKER_CONTEXT" container inspect --format '{{.Image}}' "$ai_container")"
docker --context "$DOCKER_CONTEXT" run -d --name "$proxy_name" \
  --label "com.docker.compose.project=$COMPOSE_PROJECT" \
  --label 'com.docker.compose.service=verification-order-action-proxy' \
  --network "$network" --network-alias verification-bridge-proxy \
  --entrypoint node "$image" --input-type=module --eval "$(cat "$ISSUE28_DIR/refund-fault-proxy.mjs")" \
  > "$RUN_DIR/issue28-proxy-container.txt"
proxy_created=true
for _ in {1..30}; do
  if docker --context "$DOCKER_CONTEXT" logs "$proxy_name" 2>&1 | rg -q '^fault_proxy_ready$'; then break; fi
  sleep 1
done
docker --context "$DOCKER_CONTEXT" logs "$proxy_name" 2>&1 | rg -q '^fault_proxy_ready$' || fail 'Issue 28 proxy not ready'
bridge_changed=true
compose -f "$VERIFY_DIR/bridge-fault.override.yml" up -d --no-build --force-recreate ai-service > "$RUN_DIR/issue28-bridge-start.txt" 2>&1
wait_for_health ai-service >> "$RUN_DIR/issue28-bridge-start.txt" 2>&1
node "$ISSUE28_DIR/verify-order-actions.mjs" "$RUN_DIR"

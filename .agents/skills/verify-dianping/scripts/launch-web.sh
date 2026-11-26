#!/usr/bin/env bash
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$SCRIPT_DIR/lib.sh"
require_command node
require_command docker
require_command curl
resolve_run_dir "${1:-}"
load_metadata
on_exit() { record_exit launchWeb "$?"; }
trap on_exit EXIT

image_tag="${COMPOSE_PROJECT}-web:latest"
materializer="$SCRIPT_DIR/materialize-ai-context.mjs"
source_fingerprint="$(node "$materializer" "$REPO_ROOT" --web --fingerprint)"
node "$materializer" "$REPO_ROOT" --web |
  docker --context "$DOCKER_CONTEXT" build \
    --label "dev.dianping.source-sha256=$source_fingerprint" \
    --tag "$image_tag" --file apps/web/Dockerfile - > "$RUN_DIR/web-build.txt" 2>&1
current_fingerprint="$(node "$materializer" "$REPO_ROOT" --web --fingerprint)"
image_fingerprint="$(docker --context "$DOCKER_CONTEXT" image inspect --format '{{index .Config.Labels "dev.dianping.source-sha256"}}' "$image_tag")"
[[ "$source_fingerprint" = "$current_fingerprint" && "$source_fingerprint" = "$image_fingerprint" ]] || fail 'web source changed during build or image fingerprint differs'
compose --profile web up -d --no-build web > "$RUN_DIR/web-start.txt" 2>&1
wait_for_health web
health="$(curl --fail --silent --show-error --max-time 10 http://127.0.0.1:3000/health)"
printf '%s' "$health" | jq -e '.status == "ok" and .service == "web"' >/dev/null || fail 'web health response is invalid'
jq -n --arg source "$source_fingerprint" --arg image "$(docker --context "$DOCKER_CONTEXT" image inspect --format '{{.Id}}' "$image_tag")" --argjson health "$health" '{sourceSha256:$source,image:$image,health:$health,status:"passed"}' > "$RUN_DIR/web-launch.json"
printf '%s\n' "$RUN_DIR"

#!/usr/bin/env bash

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
VERIFY_SKILL_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
REPO_ROOT="$(cd "$VERIFY_SKILL_DIR/../../.." && pwd)"
COMPOSE_FILE="$REPO_ROOT/infra/docker-compose.yml"
ENV_FILE="$REPO_ROOT/.env.example"
DEFAULT_DOCKER_CONTEXT="colima-ainative-dianping"
DEFAULT_COMPOSE_PROJECT="ai-native-dianping-verify"
VERIFY_INTERNAL_SECRET="verify-dianping-loopback-only-2026-11-23"

fail() {
  printf 'verify-dianping: %s\n' "$*" >&2
  exit 1
}

require_command() {
  command -v "$1" >/dev/null 2>&1 || fail "required command not found: $1"
}

resolve_run_dir() {
  local requested="${1:-}"
  [[ -n "$requested" ]] || fail "run directory is required (docs/verification/runs/<timestamp>)"
  [[ "$requested" != *'/../'* && "$requested" != '../'* && "$requested" != *'/..' ]] || fail "run directory may not contain '..'"

  if [[ "$requested" = /* ]]; then
    RUN_DIR="$requested"
  else
    RUN_DIR="$REPO_ROOT/$requested"
  fi

  case "$RUN_DIR" in
    "$REPO_ROOT"/docs/verification/runs/*) ;;
    *) fail "run directory must be under $REPO_ROOT/docs/verification/runs" ;;
  esac
}

select_docker_context() {
  if [[ -n "${DIANPING_DOCKER_CONTEXT:-}" ]]; then
    DOCKER_CONTEXT="$DIANPING_DOCKER_CONTEXT"
  elif docker context inspect "$DEFAULT_DOCKER_CONTEXT" >/dev/null 2>&1; then
    DOCKER_CONTEXT="$DEFAULT_DOCKER_CONTEXT"
  else
    DOCKER_CONTEXT="$(docker context show)"
  fi
  docker context inspect "$DOCKER_CONTEXT" >/dev/null 2>&1 || fail "Docker context is unavailable: $DOCKER_CONTEXT"
}

compose() {
  HMDP_DEV_RETURN_CODE=true \
  HMDP_INTERNAL_SECRET="$VERIFY_INTERNAL_SECRET" \
  INTERNAL_SERVICE_HMAC_SECRET="$VERIFY_INTERNAL_SECRET" \
  AI_ADMIN_TOKEN="$VERIFY_INTERNAL_SECRET" \
  AI_MERCHANT_GRANTS="${DIANPING_VERIFY_MERCHANT_GRANTS-2003:101}" \
  WEB_OPS_USER_IDS="${DIANPING_VERIFY_OPS_USER_IDS-2003}" \
  docker --context "$DOCKER_CONTEXT" compose \
    --project-name "$COMPOSE_PROJECT" \
    --env-file "$ENV_FILE" \
    -f "$COMPOSE_FILE" \
    "$@"
}

build_java_image() {
  require_command node
  local image_tag="${COMPOSE_PROJECT}-dianping-java:latest"
  local materializer="$SCRIPT_DIR/materialize-ai-context.mjs"
  [[ -f "$materializer" ]] || fail "Java build context materializer is missing: $materializer"

  local source_fingerprint
  source_fingerprint="$(node "$materializer" "$REPO_ROOT" --java --fingerprint)"
  if ! node "$materializer" "$REPO_ROOT" --java |
      docker --context "$DOCKER_CONTEXT" build \
        --label "dev.dianping.source-sha256=$source_fingerprint" \
        --tag "$image_tag" \
        --file Dockerfile \
        -; then
    fail 'dianping-java image build failed'
  fi
}

build_ai_service_image() {
  require_command node
  local image_tag="${COMPOSE_PROJECT}-ai-service:latest"
  local materializer="$SCRIPT_DIR/materialize-ai-context.mjs"
  [[ -f "$materializer" ]] || fail "AI build context materializer is missing: $materializer"

  local source_fingerprint
  source_fingerprint="$(node "$materializer" "$REPO_ROOT" --fingerprint)"
  if ! node "$materializer" "$REPO_ROOT" |
      docker --context "$DOCKER_CONTEXT" build \
        --label "dev.dianping.source-sha256=$source_fingerprint" \
        --tag "$image_tag" \
        --file apps/ai-service/Dockerfile \
        -; then
    fail 'ai-service image build failed'
  fi
  verify_ai_service_image "$image_tag"
}

verify_ai_service_image() {
  local image_tag="${1:-${COMPOSE_PROJECT}-ai-service:latest}"
  docker --context "$DOCKER_CONTEXT" image inspect "$image_tag" >/dev/null 2>&1 ||
    fail "verified ai-service image is missing: $image_tag"
  local expected_fingerprint image_fingerprint
  expected_fingerprint="$(node "$SCRIPT_DIR/materialize-ai-context.mjs" "$REPO_ROOT" --fingerprint)"
  image_fingerprint="$(docker --context "$DOCKER_CONTEXT" image inspect --format '{{index .Config.Labels "dev.dianping.source-sha256"}}' "$image_tag")"
  [[ "$image_fingerprint" = "$expected_fingerprint" ]] ||
    fail 'ai-service image does not match the current logical source fingerprint'

  if ! docker --context "$DOCKER_CONTEXT" run --rm --entrypoint node "$image_tag" -e '
    const fs = require("fs");
    const path = require("path");
    const roots = [
      "/workspace/apps/ai-service/src",
      "/workspace/packages/ai-core/src",
      "/workspace/packages/contracts/src",
    ];
    const bad = [];
    const walk = (dir) => {
      for (const name of fs.readdirSync(dir)) {
        const file = path.join(dir, name);
        const stat = fs.statSync(file);
        if (stat.isDirectory()) walk(file);
        else if (/\.(ts|tsx|json)$/.test(file)) {
          const prefix = fs.readFileSync(file).subarray(0, 16).toString("latin1");
          if (prefix.startsWith("%TSD-Header-###%")) bad.push(file);
        }
      }
    };
    roots.forEach(walk);
    if (bad.length > 0) {
      console.error(`TSD placeholders in image: ${bad.join(", ")}`);
      process.exit(1);
    }
  '; then
    fail 'ai-service image contains TSD placeholder files'
  fi
}

compose_ps_json() {
  local raw
  raw="$(compose --profile web ps --format json "$@")"
  printf '%s\n' "$raw" | jq -s 'if length == 1 and (.[0] | type) == "array" then .[0] else . end'
}

record_exit() {
  local phase="$1"
  local code="$2"
  local output="$RUN_DIR/exit-codes.json"
  local temporary="$output.tmp.$$"
  local finished_at
  finished_at="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  mkdir -p "$RUN_DIR"

  if [[ -f "$output" ]]; then
    jq \
      --arg phase "$phase" \
      --arg finishedAt "$finished_at" \
      --argjson exitCode "$code" \
      '.checks[$phase] = {exitCode: $exitCode, finishedAt: $finishedAt}' \
      "$output" > "$temporary"
  else
    jq -n \
      --arg phase "$phase" \
      --arg finishedAt "$finished_at" \
      --argjson exitCode "$code" \
      '{checks: {($phase): {exitCode: $exitCode, finishedAt: $finishedAt}}}' > "$temporary"
  fi
  mv "$temporary" "$output"
}

load_metadata() {
  local metadata="$RUN_DIR/run-metadata.json"
  [[ -f "$metadata" ]] || fail "run metadata is missing: $metadata"
  DOCKER_CONTEXT="$(jq -er '.dockerContext' "$metadata")"
  COMPOSE_PROJECT="$(jq -er '.composeProject' "$metadata")"
  [[ "$COMPOSE_PROJECT" = "$DEFAULT_COMPOSE_PROJECT" ]] || fail "refusing unexpected Compose project: $COMPOSE_PROJECT"
  docker context inspect "$DOCKER_CONTEXT" >/dev/null 2>&1 || fail "Docker context is unavailable: $DOCKER_CONTEXT"
}

project_container_count() {
  docker --context "$DOCKER_CONTEXT" ps -a \
    --filter "label=com.docker.compose.project=$COMPOSE_PROJECT" \
    --format '{{.ID}}' | wc -l | tr -d ' '
}

project_volume_count() {
  docker --context "$DOCKER_CONTEXT" volume ls \
    --filter "label=com.docker.compose.project=$COMPOSE_PROJECT" \
    --format '{{.Name}}' | wc -l | tr -d ' '
}

project_network_count() {
  docker --context "$DOCKER_CONTEXT" network ls \
    --filter "label=com.docker.compose.project=$COMPOSE_PROJECT" \
    --format '{{.Name}}' | wc -l | tr -d ' '
}

wait_for_health() {
  local service="$1"
  local attempts="${2:-120}"
  local health=""
  local attempt

  for ((attempt = 1; attempt <= attempts; attempt++)); do
    health="$(compose_ps_json "$service" 2>/dev/null | jq -r '.[0].Health // empty' 2>/dev/null || true)"
    if [[ "$health" = "healthy" ]]; then
      return 0
    fi
    sleep 2
  done
  fail "service did not become healthy: $service (last health=$health)"
}

mysql_query() {
  compose exec -T mysql mysql \
    --default-character-set=utf8mb4 \
    -uroot -phmdp-dev-root \
    --batch --skip-column-names \
    -e "$1" 2>/dev/null
}

postgres_query() {
  compose exec -T postgres psql \
    -U dianping_ai -d dianping_ai \
    --tuples-only --no-align --set ON_ERROR_STOP=1 \
    -c "$1"
}

redis_command() {
  compose exec -T redis redis-cli -n 6 --raw "$@"
}

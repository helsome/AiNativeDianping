#!/usr/bin/env bash

set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=./lib.sh
source "$SCRIPT_DIR/lib.sh"

require_command docker
require_command curl
require_command jq
resolve_run_dir "${1:-}"
select_docker_context
COMPOSE_PROJECT="${DIANPING_VERIFY_PROJECT:-$DEFAULT_COMPOSE_PROJECT}"
[[ "$COMPOSE_PROJECT" = "$DEFAULT_COMPOSE_PROJECT" ]] || fail "verification project must be $DEFAULT_COMPOSE_PROJECT"
USE_VERIFIED_AI_IMAGE="${DIANPING_USE_VERIFIED_AI_IMAGE:-false}"
[[ "$USE_VERIFIED_AI_IMAGE" = "true" || "$USE_VERIFIED_AI_IMAGE" = "false" ]] || fail 'DIANPING_USE_VERIFIED_AI_IMAGE must be true or false'
[[ ! -e "$RUN_DIR/run-metadata.json" ]] || fail "run directory already contains metadata: $RUN_DIR"
[[ "$(project_container_count)" = "0" ]] || fail "verification project already has containers; run cleanup with its original run directory"
[[ "$(project_volume_count)" = "0" ]] || fail "verification project already has volumes; run cleanup with its original run directory"
[[ "$(project_network_count)" = "0" ]] || fail "verification project already has a network; run cleanup with its original run directory"
mkdir -p "$RUN_DIR"

on_exit() {
  local code=$?
  record_exit launch "$code"
}
trap on_exit EXIT

jq -n \
  --arg startedAt "$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
  --arg dockerContext "$DOCKER_CONTEXT" \
  --arg composeProject "$COMPOSE_PROJECT" \
  --arg composeFile "$COMPOSE_FILE" \
  --arg envFile "$ENV_FILE" \
  --argjson usedVerifiedAiImage "$USE_VERIFIED_AI_IMAGE" \
  '{startedAt: $startedAt, dockerContext: $dockerContext, composeProject: $composeProject, composeFile: $composeFile, envFile: $envFile, usedVerifiedAiImage: $usedVerifiedAiImage}' \
  > "$RUN_DIR/run-metadata.json"

build_java_image
if [[ "$USE_VERIFIED_AI_IMAGE" = "true" ]]; then
  verify_ai_service_image
else
  build_ai_service_image
fi
compose up -d --no-build

for service in mysql redis rabbitmq postgres dianping-java ai-service; do
  wait_for_health "$service"
done

seed_users="$(mysql_query "SELECT COUNT(*) FROM hmdp.tb_user WHERE id IN (2001, 2002, 2003);")"
seed_shops="$(mysql_query "SELECT COUNT(*) FROM hmdp.tb_shop WHERE id BETWEEN 101 AND 106;")"
postgres_tables="$(postgres_query "SELECT COUNT(*) FROM information_schema.tables WHERE table_schema='public';" | tr -d '[:space:]')"
geo_members="$(redis_command ZCARD shop:geo:1)"
seckill_stock="$(redis_command GET seckill:stock:202)"
ai_health="$(curl --silent --show-error --max-time 30 http://127.0.0.1:8082/health)"
ai_scenes="$(curl --silent --show-error --max-time 30 http://127.0.0.1:8082/api/v1/ai/scenes)"
ai_scene_count="$(printf '%s' "$ai_scenes" | jq '[.scenes[] | select(.sceneId == "kernel.self_check")] | length')"
ai_event_scene_count="$(printf '%s' "$ai_scenes" | jq '[.scenes[] | select(.sceneId == "kernel.event_self_check" and .strategy == "async_event_pipeline")] | length')"
ai_event_queue="$(curl --silent --show-error --max-time 30 --user 'dianping:dianping-dev' 'http://127.0.0.1:15672/api/queues/%2F/dianping.ai.events')"
ai_event_dlq="$(curl --silent --show-error --max-time 30 --user 'dianping:dianping-dev' 'http://127.0.0.1:15672/api/queues/%2F/dianping.ai.events.dlq')"

[[ "$seed_users" = "3" ]] || fail "expected 3 verification users, got $seed_users"
[[ "$seed_shops" = "6" ]] || fail "expected 6 Wave-0 shops, got $seed_shops"
[[ "$postgres_tables" -ge 7 ]] || fail "expected at least 7 PostgreSQL ledger tables, got $postgres_tables"
[[ "$geo_members" -gt 0 ]] || fail "GEO warmup is empty for shop:geo:1"
[[ "$seckill_stock" = "5" ]] || fail "expected cold-start stock 5 for voucher 202, got $seckill_stock"
printf '%s' "$ai_health" | jq -e '.status == "ok" and ([.dependencies[] | select(.status != "up")] | length == 0)' >/dev/null || fail 'ai-service dependencies are not ready'
[[ "$ai_scene_count" = '1' ]] || fail 'kernel.self_check scene is not registered'
[[ "$ai_event_scene_count" = '0' ]] || fail 'broker-only kernel.event_self_check scene leaked into the public scene catalog'
printf '%s' "$ai_health" | jq -e '.scenes >= 2' >/dev/null || fail 'internal broker scene is not registered in the runtime'
printf '%s' "$ai_event_queue" | jq -e '.durable == true and .consumers == 1' >/dev/null || fail 'AI event worker queue is not durable or has no consumer'
printf '%s' "$ai_event_dlq" | jq -e '.durable == true' >/dev/null || fail 'AI event dead-letter queue is not durable'

{
  printf 'launched_at_utc=%s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  printf 'docker_context=%s\n' "$DOCKER_CONTEXT"
  printf 'compose_project=%s\n' "$COMPOSE_PROJECT"
  printf 'used_verified_ai_image=%s\n' "$USE_VERIFIED_AI_IMAGE"
  printf 'ai_source_sha256=%s\n' "$(node "$SCRIPT_DIR/materialize-ai-context.mjs" "$REPO_ROOT" --fingerprint)"
  printf 'ai_image=%s\n' "$(docker --context "$DOCKER_CONTEXT" image inspect --format '{{.Id}}' "${COMPOSE_PROJECT}-ai-service:latest")"
  printf 'services=mysql,redis,rabbitmq,postgres,dianping-java,ai-service\n'
  printf 'seed_users=%s\n' "$seed_users"
  printf 'wave0_shops=%s\n' "$seed_shops"
  printf 'postgres_tables=%s\n' "$postgres_tables"
  printf 'geo_type1_members=%s\n' "$geo_members"
  printf 'seckill_202_stock=%s\n' "$seckill_stock"
  printf 'ai_service_status=%s\n' "$(printf '%s' "$ai_health" | jq -r '.status')"
  printf 'ai_kernel_self_check_scenes=%s\n' "$ai_scene_count"
  printf 'ai_public_broker_scene_count=%s\n' "$ai_event_scene_count"
  printf 'ai_event_queue_consumers=%s\n' "$(printf '%s' "$ai_event_queue" | jq -r '.consumers')"
  printf 'ai_event_dlq_durable=%s\n' "$(printf '%s' "$ai_event_dlq" | jq -r '.durable')"
} > "$RUN_DIR/launch.txt"

printf '%s\n' "$RUN_DIR"

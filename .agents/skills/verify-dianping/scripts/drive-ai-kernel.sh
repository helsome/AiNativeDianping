#!/usr/bin/env bash

set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=./lib.sh
source "$SCRIPT_DIR/lib.sh"

require_command docker
require_command curl
require_command jq
resolve_run_dir "${1:-}"
load_metadata

crash_barrier_installed=false
crash_service_needs_recovery=false

remove_crash_barrier() {
  postgres_query "SET lock_timeout='10s'; DROP TRIGGER IF EXISTS verify_crash_before_processed ON ai_event_dedup; DROP FUNCTION IF EXISTS verify_crash_before_processed(); DROP TRIGGER IF EXISTS verify_reclaim_before_effect ON ai_event_effects; DROP FUNCTION IF EXISTS verify_reclaim_before_effect();" >/dev/null || return 1
  crash_barrier_installed=false
}

recover_crashed_ai_service() {
  if [[ "$crash_service_needs_recovery" = 'true' ]]; then
    compose up -d --force-recreate --no-deps --no-build ai-service >/dev/null || return 1
    wait_for_health ai-service || return 1
    crash_service_needs_recovery=false
  fi
}

on_exit() {
  local code=$?
  if [[ "$crash_barrier_installed" = 'true' ]]; then
    remove_crash_barrier || code=1
  fi
  recover_crashed_ai_service || code=1
  record_exit driveAiKernel "$code"
  trap - EXIT
  exit "$code"
}
trap on_exit EXIT

assert_success() {
  local body="$1"
  local label="$2"
  printf '%s' "$body" | jq -e '.success == true' >/dev/null || fail "$label failed: $body"
}

authenticated_request() {
  local token="$1"
  shift
  printf 'header = "authorization: %s"\n' "$token" | \
    curl --config - --silent --show-error --max-time 30 "$@"
}

ai_authenticated_request() {
  local token="$1"
  shift
  printf 'header = "authorization: Bearer %s"\n' "$token" | \
    curl --config - --silent --show-error --max-time 30 "$@"
}

admin_request() {
  printf 'header = "authorization: Bearer %s"\n' "$VERIFY_INTERNAL_SECRET" | \
    curl --config - --silent --show-error --max-time 30 "$@"
}

rabbit_queue_snapshot() {
  local queue_name="$1"
  curl --silent --show-error --max-time 30 \
    --user 'dianping:dianping-dev' \
    "http://127.0.0.1:15672/api/queues/%2F/$queue_name" | \
    jq -c '{
      name,
      messages: (.messages // 0),
      messagesReady: (.messages_ready // 0),
      messagesUnacknowledged: (.messages_unacknowledged // 0),
      consumers: (.consumers // 0),
      stats: {
        publish: (.message_stats.publish // 0),
        deliver: (.message_stats.deliver // 0),
        ack: (.message_stats.ack // 0),
        redeliver: (.message_stats.redeliver // 0)
      }
    }'
}

rabbit_queue_delta() {
  local baseline="$1"
  local final="$2"
  jq -nc \
    --argjson baseline "$baseline" \
    --argjson final "$final" \
    '{
      messages: ($final.messages - $baseline.messages),
      messagesReady: ($final.messagesReady - $baseline.messagesReady),
      messagesUnacknowledged: ($final.messagesUnacknowledged - $baseline.messagesUnacknowledged),
      publish: ($final.stats.publish - $baseline.stats.publish),
      deliver: ($final.stats.deliver - $baseline.stats.deliver),
      ack: ($final.stats.ack - $baseline.stats.ack),
      redeliver: ($final.stats.redeliver - $baseline.stats.redeliver)
    }'
}

rabbit_dlq_event_count() {
  local event_id="$1"
  curl --silent --show-error --max-time 30 \
    --user 'dianping:dianping-dev' \
    -X POST \
    -H 'content-type: application/json' \
    --data '{"count":1000,"ackmode":"ack_requeue_true","encoding":"auto","truncate":50000}' \
    'http://127.0.0.1:15672/api/queues/%2F/dianping.ai.events.dlq/get' | \
    jq --arg eventId "$event_id" '[.[] | (.payload | fromjson?) | select(.eventId == $eventId)] | length'
}

wait_for_rabbit_quiescence() {
  local previous=''
  local stable=0
  local current
  for _ in {1..120}; do
    current="$(jq -nc \
      --argjson main "$(rabbit_queue_snapshot "$ai_queue_name")" \
      --argjson dlq "$(rabbit_queue_snapshot "$ai_dlq_name")" \
      --argjson pendingOutbox "$(mysql_query 'SELECT COUNT(*) FROM hmdp.tb_domain_event_outbox;')" \
      '{main: $main, dlq: $dlq, pendingOutbox: $pendingOutbox}')"
    printf '%s\n' "$current" > "$RUN_DIR/ai-rabbit-quiescence.json"
    if printf '%s' "$current" | jq -e '.pendingOutbox == 0 and .main.messages == 0 and .main.messagesUnacknowledged == 0 and .main.consumers == 1' >/dev/null 2>&1 && \
        [[ "$current" = "$previous" ]]; then
      stable=$((stable + 1))
      if [[ "$stable" -ge 10 ]]; then
        return
      fi
    else
      stable=0
    fi
    previous="$current"
    sleep 1
  done
  fail 'Rabbit queues did not become quiescent after the Java baseline'
}

publish_domain_event() {
  local routing_key="$1"
  local payload="$2"
  local publish_body
  publish_body="$(jq -nc \
    --arg routingKey "$routing_key" \
    --arg payload "$payload" \
    '{properties: {}, routing_key: $routingKey, payload: $payload, payload_encoding: "string"}')"
  curl --silent --show-error --max-time 30 \
    --user 'dianping:dianping-dev' \
    -X POST \
    -H 'content-type: application/json' \
    --data "$publish_body" \
    'http://127.0.0.1:15672/api/exchanges/%2F/dianping.events/publish'
}

async_runs_for_event() {
  local event_id="$1"
  postgres_query "SELECT COALESCE(json_agg(json_build_object('runId', id::text, 'status', status, 'outcome', output->'result'->>'outcome', 'errorCode', error_code) ORDER BY created_at), '[]'::json)::text FROM ai_runs WHERE scene_id='kernel.event_self_check' AND request->'metadata'->'event'->>'eventId'='$event_id';"
}

java_base_url='http://127.0.0.1:8081'
ai_base_url='http://127.0.0.1:8082'
identifier='demo.merchant@dianping.local'

code_response="$(curl --silent --show-error --max-time 30 -X POST --get --data-urlencode "phone=$identifier" "$java_base_url/user/code")"
assert_success "$code_response" 'AI verification code request'
code="$(printf '%s' "$code_response" | jq -er '.data')"
login_response="$(curl --silent --show-error --max-time 30 -X POST -H 'content-type: application/json' --data "{\"phone\":\"$identifier\",\"code\":\"$code\"}" "$java_base_url/user/login")"
assert_success "$login_response" 'AI verification login'
token="$(printf '%s' "$login_response" | jq -er '.data')"
me_response="$(authenticated_request "$token" "$java_base_url/user/me")"
assert_success "$me_response" 'AI verification identity lookup'
[[ "$(printf '%s' "$me_response" | jq -r '.data.id | tostring')" = '2003' ]] || fail 'AI verification identity mismatch'

health_response="$(curl --silent --show-error --max-time 30 "$ai_base_url/health")"
printf '%s' "$health_response" | jq -e '.status == "ok" and .scenes >= 1 and ([.dependencies[] | select(.status != "up")] | length == 0)' >/dev/null || fail 'AI health dependencies are not all up'
scenes_response="$(curl --silent --show-error --max-time 30 "$ai_base_url/api/v1/ai/scenes")"
printf '%s' "$scenes_response" | jq -e '.scenes | any(.sceneId == "kernel.self_check" and .strategy == "fast_tool_route")' >/dev/null || fail 'kernel.self_check scene is missing'

sse_headers_file="$(mktemp)"
sse_body_file="$(mktemp)"
ai_authenticated_request "$token" \
  -D "$sse_headers_file" \
  -o "$sse_body_file" \
  -X POST \
  -H 'content-type: application/json' \
  --data '{"sceneId":"kernel.self_check","input":"101","userId":"2003"}' \
  "$ai_base_url/api/v1/ai/runs"
run_id="$(tr -d '\r' < "$sse_headers_file" | grep -i '^x-run-id:' | cut -d' ' -f2)"
[[ -n "$run_id" ]] || fail 'AI run response did not include x-run-id'
grep -q '^event: run.completed$' "$sse_body_file" || fail 'AI SSE stream did not retain the compatibility completion event'
for event_name in route_decided turn_started tool_called result_submitted run_finished; do
  grep -q "^event: ${event_name}$" "$sse_body_file" || fail "AI SSE stream is missing standard event ${event_name}"
done
grep -q '"toolName":"shop_detail"' "$sse_body_file" || fail 'AI SSE stream did not execute shop_detail'
first_event_id="$(grep '^id: ' "$sse_body_file" | cut -d' ' -f2 | head -n 1)"
[[ -n "$first_event_id" ]] || fail 'AI SSE stream has no event id'
cp "$sse_body_file" "$RUN_DIR/ai-sse-transcript.txt"
rm -f "$sse_headers_file" "$sse_body_file"

run_response="$(ai_authenticated_request "$token" "$ai_base_url/api/v1/ai/runs/$run_id")"
printf '%s' "$run_response" | jq -e '.run.status == "completed" and .run.sceneId == "kernel.self_check" and .run.strategy == "fast_tool_route"' >/dev/null || fail 'AI run did not complete through the expected scene'

xray_response=''
for _ in {1..30}; do
  xray_response="$(ai_authenticated_request "$token" "$ai_base_url/api/v1/ai/runs/$run_id/xray")"
  if printf '%s' "$xray_response" | jq -e '.routeReason != "route_unavailable" and .toolCallCount == 1' >/dev/null 2>&1; then
    break
  fi
  sleep 1
done
printf '%s' "$xray_response" | jq -e '.routeReason != "route_unavailable" and .toolCallCount == 1' >/dev/null || fail 'AI X-Ray was not durably available'

replay_response="$(ai_authenticated_request "$token" -H "Last-Event-ID: $first_event_id" "$ai_base_url/api/v1/ai/runs/$run_id/events?follow=0")"
replay_event_count="$(printf '%s' "$replay_response" | grep -c '^id: ' | tr -d ' ')"
[[ "$replay_event_count" -gt 0 ]] || fail 'AI replay returned no events after the cursor'
if printf '%s' "$replay_response" | grep -q "^id: $first_event_id$"; then
  fail 'AI replay repeated the cursor event'
fi

ai_queue_name='dianping.ai.events'
ai_dlq_name='dianping.ai.events.dlq'
wait_for_rabbit_quiescence
duplicate_main_baseline="$(rabbit_queue_snapshot "$ai_queue_name")"
duplicate_dlq_baseline="$(rabbit_queue_snapshot "$ai_dlq_name")"

kernel_event_payload="$(jq -nc \
  --arg eventId "$run_id" \
  --arg occurredAt "$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
  '{schemaVersion: 1, eventId: $eventId, eventType: "kernel.self_check", aggregateType: "kernel", aggregateId: "1", occurredAt: $occurredAt, payload: {probe: "ai-service"}}')"
kernel_publish_first="$(publish_domain_event 'kernel.self_check' "$kernel_event_payload")"
printf '%s' "$kernel_publish_first" | jq -e '.routed == true' >/dev/null || fail 'first kernel event was not routed through RabbitMQ'

event_dedup_state=''
first_async_runs='[]'
first_main_final="$duplicate_main_baseline"
first_main_delta='{}'
for _ in {1..30}; do
  event_dedup_state="$(postgres_query "SELECT json_build_object('status', status, 'attemptCount', attempt_count, 'processedAt', processed_at, 'rows', COUNT(*) OVER ())::text FROM ai_event_dedup WHERE payload->>'eventId'='$run_id';")"
  first_async_runs="$(async_runs_for_event "$run_id")"
  first_main_final="$(rabbit_queue_snapshot "$ai_queue_name")"
  first_main_delta="$(rabbit_queue_delta "$duplicate_main_baseline" "$first_main_final")"
  if [[ -n "$event_dedup_state" ]] && \
      printf '%s' "$event_dedup_state" | jq -e '.status == "processed" and .rows == 1 and .processedAt != null' >/dev/null 2>&1 && \
      printf '%s' "$first_async_runs" | jq -e 'length == 1 and .[0].status == "completed" and .[0].outcome == "processed"' >/dev/null 2>&1 && \
      printf '%s' "$first_main_final" | jq -e '.messages == 0 and .consumers == 1' >/dev/null 2>&1 && \
      printf '%s' "$first_main_delta" | jq -e '.ack == 1 and .redeliver == 0' >/dev/null 2>&1; then
    break
  fi
  sleep 1
done
[[ -n "$event_dedup_state" ]] && printf '%s' "$event_dedup_state" | jq -e '.status == "processed" and .rows == 1 and .processedAt != null' >/dev/null || fail 'first Rabbit event did not reach the durable PostgreSQL dedup boundary'
printf '%s' "$first_async_runs" | jq -e 'length == 1 and .[0].status == "completed" and .[0].outcome == "processed"' >/dev/null || fail 'first Rabbit event did not produce one processed durable async run'
printf '%s' "$first_main_final" | jq -e '.messages == 0 and .consumers == 1' >/dev/null || fail 'AI Rabbit worker queue did not drain after the first delivery'
printf '%s' "$first_main_delta" | jq -e '.ack == 1 and .redeliver == 0' >/dev/null || fail 'first Rabbit delivery did not produce exactly one acknowledgement without redelivery'

kernel_publish_second="$(publish_domain_event 'kernel.self_check' "$kernel_event_payload")"
printf '%s' "$kernel_publish_second" | jq -e '.routed == true' >/dev/null || fail 'duplicate kernel event was not routed through RabbitMQ'
duplicate_async_runs='[]'
duplicate_main_final="$first_main_final"
duplicate_main_delta="$first_main_delta"
duplicate_dlq_final="$duplicate_dlq_baseline"
duplicate_dlq_delta='{}'
duplicate_dlq_event_count=0
for _ in {1..30}; do
  duplicate_async_runs="$(async_runs_for_event "$run_id")"
  duplicate_main_final="$(rabbit_queue_snapshot "$ai_queue_name")"
  duplicate_main_delta="$(rabbit_queue_delta "$duplicate_main_baseline" "$duplicate_main_final")"
  duplicate_dlq_final="$(rabbit_queue_snapshot "$ai_dlq_name")"
  duplicate_dlq_delta="$(rabbit_queue_delta "$duplicate_dlq_baseline" "$duplicate_dlq_final")"
  duplicate_dlq_event_count="$(rabbit_dlq_event_count "$run_id")"
  if printf '%s' "$duplicate_async_runs" | jq -e 'length == 2 and all(.status == "completed") and ((map(.outcome) | sort) == ["duplicate", "processed"])' >/dev/null 2>&1 && \
      printf '%s' "$duplicate_main_final" | jq -e '.messages == 0 and .consumers == 1' >/dev/null 2>&1 && \
      printf '%s' "$duplicate_main_delta" | jq -e '.ack == 2 and .redeliver == 0' >/dev/null 2>&1 && \
      [[ "$duplicate_dlq_event_count" = '0' ]]; then
    break
  fi
  sleep 1
done
jq -n --argjson baseline "$duplicate_main_baseline" --argjson final "$duplicate_main_final" --argjson delta "$duplicate_main_delta" --argjson runs "$duplicate_async_runs" '{baseline:$baseline,final:$final,delta:$delta,runs:$runs}' > "$RUN_DIR/ai-rabbit-duplicate-progress.json"
printf '%s' "$duplicate_async_runs" | jq -e 'length == 2 and all(.status == "completed") and ((map(.outcome) | sort) == ["duplicate", "processed"])' >/dev/null || fail 'duplicate Rabbit delivery did not produce processed and duplicate durable async outputs'
printf '%s' "$duplicate_main_final" | jq -e '.messages == 0 and .consumers == 1' >/dev/null || fail 'AI Rabbit worker queue did not drain after duplicate delivery'
printf '%s' "$duplicate_main_delta" | jq -e '.ack == 2 and .redeliver == 0' >/dev/null || fail 'original and duplicate Rabbit deliveries were not acknowledged exactly once each'
[[ "$duplicate_dlq_event_count" = '0' ]] || fail 'processed or duplicate delivery entered the broker DLQ'
observable_processed_count="$(printf '%s' "$duplicate_async_runs" | jq '[.[] | select(.outcome == "processed")] | length')"
observable_duplicate_count="$(printf '%s' "$duplicate_async_runs" | jq '[.[] | select(.outcome == "duplicate")] | length')"
[[ "$observable_processed_count" = '1' && "$observable_duplicate_count" = '1' ]] || fail 'durable async outcomes did not prove one processed admission and one duplicate no-op'
observable_effect_state="$(postgres_query "SELECT json_build_object('rows', COUNT(*), 'eventType', MIN(event_type))::text FROM ai_event_effects WHERE event_id='$run_id'::uuid;")"
printf '%s' "$observable_effect_state" | jq -e '.rows == 1 and .eventType == "kernel.self_check"' >/dev/null || fail 'duplicate delivery did not preserve exactly one durable handler side effect'

unmatched_event_id="$(postgres_query 'SELECT gen_random_uuid()::text;' | tr -d '[:space:]')"
unmatched_event_payload="$(jq -nc \
  --arg eventId "$unmatched_event_id" \
  --arg occurredAt "$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
  '{schemaVersion: 1, eventId: $eventId, eventType: "order.created", aggregateType: "voucher_order", aggregateId: "900099", occurredAt: $occurredAt, payload: {orderId: "900099", voucherId: "201", userId: "2001"}}')"
wait_for_rabbit_quiescence
unmatched_main_baseline="$(rabbit_queue_snapshot "$ai_queue_name")"
unmatched_dlq_baseline="$(rabbit_queue_snapshot "$ai_dlq_name")"
unmatched_publish="$(publish_domain_event 'order.created' "$unmatched_event_payload")"
printf '%s' "$unmatched_publish" | jq -e '.routed == true' >/dev/null || fail 'unmatched event was not routed through RabbitMQ'
unmatched_main_final="$unmatched_main_baseline"
unmatched_dlq_final="$unmatched_dlq_baseline"
unmatched_main_delta='{}'
unmatched_dlq_delta='{}'
unmatched_dlq_event_count=0
for _ in {1..30}; do
  unmatched_main_final="$(rabbit_queue_snapshot "$ai_queue_name")"
  unmatched_dlq_final="$(rabbit_queue_snapshot "$ai_dlq_name")"
  unmatched_main_delta="$(rabbit_queue_delta "$unmatched_main_baseline" "$unmatched_main_final")"
  unmatched_dlq_delta="$(rabbit_queue_delta "$unmatched_dlq_baseline" "$unmatched_dlq_final")"
  unmatched_dlq_event_count="$(rabbit_dlq_event_count "$unmatched_event_id")"
  if printf '%s' "$unmatched_main_final" | jq -e '.messages == 0 and .consumers == 1' >/dev/null 2>&1 && \
      printf '%s' "$unmatched_main_delta" | jq -e '.deliver == 1 and .ack == 0 and .redeliver == 0' >/dev/null 2>&1 && \
      [[ "$unmatched_dlq_event_count" = '1' ]]; then
    break
  fi
  sleep 1
done
jq -n --argjson baseline "$unmatched_main_baseline" --argjson final "$unmatched_main_final" --argjson delta "$unmatched_main_delta" --argjson dlqBaseline "$unmatched_dlq_baseline" --argjson dlqFinal "$unmatched_dlq_final" --argjson matchingDlqEvents "$unmatched_dlq_event_count" '{baseline:$baseline,final:$final,delta:$delta,dlqBaseline:$dlqBaseline,dlqFinal:$dlqFinal,matchingDlqEvents:$matchingDlqEvents}' > "$RUN_DIR/ai-unmatched-queue-observations.json"
printf '%s' "$unmatched_main_final" | jq -e '.messages == 0 and .consumers == 1' >/dev/null || fail 'main Rabbit queue did not drain after unmatched event'
printf '%s' "$unmatched_main_delta" | jq -e '.deliver == 1 and .ack == 0 and .redeliver == 0' >/dev/null || fail 'unmatched event was acknowledged or entered a requeue storm'
[[ "$unmatched_dlq_event_count" = '1' ]] || fail 'unmatched event did not enter the broker DLQ exactly once'
unmatched_postgres="$(postgres_query "SELECT json_build_object('runCount', (SELECT COUNT(*) FROM ai_runs WHERE request->'metadata'->'event'->>'eventId'='$unmatched_event_id'), 'dedupCount', (SELECT COUNT(*) FROM ai_event_dedup WHERE payload->>'eventId'='$unmatched_event_id'))::text;")"
printf '%s' "$unmatched_postgres" | jq -e '.runCount == 0 and .dedupCount == 0' >/dev/null || fail 'unmatched event unexpectedly entered an async scene or dedup store'

crash_event_id="$(postgres_query 'SELECT gen_random_uuid()::text;' | tr -d '[:space:]')"
crash_event_payload="$(jq -nc \
  --arg eventId "$crash_event_id" \
  --arg occurredAt "$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
  '{schemaVersion: 1, eventId: $eventId, eventType: "kernel.self_check", aggregateType: "kernel", aggregateId: "1", occurredAt: $occurredAt, payload: {probe: "ai-service"}}')"
remove_crash_barrier
postgres_query "CREATE FUNCTION verify_crash_before_processed() RETURNS trigger LANGUAGE plpgsql AS \$verify\$ BEGIN IF OLD.status='processing' AND NEW.status='processed' AND NEW.payload->>'eventId'='$crash_event_id' THEN PERFORM set_config('client_connection_check_interval', '100ms', true); PERFORM pg_sleep(120); END IF; RETURN NEW; END; \$verify\$; CREATE TRIGGER verify_crash_before_processed BEFORE UPDATE ON ai_event_dedup FOR EACH ROW EXECUTE FUNCTION verify_crash_before_processed();" >/dev/null
crash_barrier_installed=true

wait_for_rabbit_quiescence
crash_main_baseline="$(rabbit_queue_snapshot "$ai_queue_name")"
crash_dlq_baseline="$(rabbit_queue_snapshot "$ai_dlq_name")"
crash_publish="$(publish_domain_event 'kernel.self_check' "$crash_event_payload")"
printf '%s' "$crash_publish" | jq -e '.routed == true' >/dev/null || fail 'crash-window event was not routed through RabbitMQ'

crash_pre_kill_state=''
crash_pre_kill_runs='[]'
crash_pre_kill_queue="$crash_main_baseline"
for _ in {1..30}; do
  crash_pre_kill_state="$(postgres_query "SELECT json_build_object('status', status, 'attemptCount', attempt_count, 'claimToken', claim_token::text, 'leaseExpiresAt', lease_expires_at, 'effectRows', (SELECT COUNT(*) FROM ai_event_effects WHERE event_id='$crash_event_id'::uuid))::text FROM ai_event_dedup WHERE payload->>'eventId'='$crash_event_id';")"
  crash_pre_kill_runs="$(async_runs_for_event "$crash_event_id")"
  crash_pre_kill_queue="$(rabbit_queue_snapshot "$ai_queue_name")"
  if [[ -n "$crash_pre_kill_state" ]] && \
      printf '%s' "$crash_pre_kill_state" | jq -e '.status == "processing" and .attemptCount == 0 and .claimToken != null and .effectRows == 1' >/dev/null 2>&1 && \
      printf '%s' "$crash_pre_kill_runs" | jq -e 'length == 1 and .[0].status == "running"' >/dev/null 2>&1 && \
      printf '%s' "$crash_pre_kill_queue" | jq -e '.messagesUnacknowledged == 1 and .consumers == 1' >/dev/null 2>&1; then
    break
  fi
  sleep 1
done
[[ -n "$crash_pre_kill_state" ]] && printf '%s' "$crash_pre_kill_state" | jq -e '.status == "processing" and .attemptCount == 0 and .claimToken != null and .effectRows == 1' >/dev/null || fail 'crash barrier did not expose a committed effect before dedup success'
printf '%s' "$crash_pre_kill_runs" | jq -e 'length == 1 and .[0].status == "running"' >/dev/null || fail 'pre-crash async run was not running at the dedup success barrier'
printf '%s' "$crash_pre_kill_queue" | jq -e '.messagesUnacknowledged == 1 and .consumers == 1' >/dev/null || fail 'crash-window Rabbit delivery was not held unacknowledged'
crash_stale_claim_token="$(printf '%s' "$crash_pre_kill_state" | jq -er '.claimToken')"
crash_barrier_backend="$(postgres_query "SELECT COALESCE(json_agg(json_build_object('pid',pid,'backendStart',backend_start,'queryStart',query_start)), '[]'::json)::text FROM pg_stat_activity WHERE datname=current_database() AND wait_event='PgSleep' AND query LIKE '%UPDATE ai_event_dedup%';")"
printf '%s' "$crash_barrier_backend" | jq -e 'length == 1' >/dev/null || fail 'could not identify one exact blocked dedup-success statement'
jq -n --argjson ledger "$crash_pre_kill_state" --argjson runs "$crash_pre_kill_runs" --argjson queue "$crash_pre_kill_queue" --argjson backend "$crash_barrier_backend" '{beforeCrash:{ledger:($ledger | del(.claimToken)), runs:$runs, queue:$queue, backend:$backend}}' > "$RUN_DIR/ai-crash-progress.json"

crash_container_id="$(compose ps -q ai-service | tr -d '[:space:]')"
[[ -n "$crash_container_id" ]] || fail 'could not resolve the isolated ai-service container'
docker --context "$DOCKER_CONTEXT" update --restart=no "$crash_container_id" >/dev/null
crash_service_needs_recovery=true
docker --context "$DOCKER_CONTEXT" kill --signal=KILL "$crash_container_id" >/dev/null

crash_post_kill_queue="$crash_pre_kill_queue"
for _ in {1..30}; do
  crash_post_kill_queue="$(rabbit_queue_snapshot "$ai_queue_name")"
  if printf '%s' "$crash_post_kill_queue" | jq -e '.messagesReady == 1 and .messagesUnacknowledged == 0 and .consumers == 0' >/dev/null 2>&1; then
    break
  fi
  sleep 1
done
printf '%s' "$crash_post_kill_queue" | jq -e '.messagesReady == 1 and .messagesUnacknowledged == 0 and .consumers == 0' >/dev/null || fail 'RabbitMQ did not retain the unacknowledged message after the hard crash'
crash_backend_pid="$(printf '%s' "$crash_barrier_backend" | jq -er '.[0].pid')"
crash_backend_start="$(printf '%s' "$crash_barrier_backend" | jq -er '.[0].backendStart')"
crash_query_start="$(printf '%s' "$crash_barrier_backend" | jq -er '.[0].queryStart')"
crash_barrier_cancellation="$(postgres_query "SELECT json_build_object('cancelledStatements', COUNT(*) FILTER (WHERE pg_cancel_backend(pid)))::text FROM pg_stat_activity WHERE pid=$crash_backend_pid AND backend_start='$crash_backend_start'::timestamptz AND query_start='$crash_query_start'::timestamptz AND datname=current_database() AND wait_event='PgSleep' AND query LIKE '%UPDATE ai_event_dedup%';")"

remove_crash_barrier
crash_expired_state=''
for _ in {1..60}; do
  crash_expired_state="$(postgres_query "SELECT json_build_object('status', status, 'attemptCount', attempt_count, 'claimToken', claim_token::text, 'leaseExpired', lease_expires_at <= clock_timestamp())::text FROM ai_event_dedup WHERE payload->>'eventId'='$crash_event_id';")"
  if [[ -n "$crash_expired_state" ]] && printf '%s' "$crash_expired_state" | jq -e '.status == "processing" and .attemptCount == 0 and .claimToken != null and .leaseExpired == true' >/dev/null 2>&1; then
    break
  fi
  sleep 1
done
[[ -n "$crash_expired_state" ]] && printf '%s' "$crash_expired_state" | jq -e '.status == "processing" and .attemptCount == 0 and .claimToken != null and .leaseExpired == true' >/dev/null || fail 'crashed claim did not expire while the consumer was offline'

postgres_query "CREATE FUNCTION verify_reclaim_before_effect() RETURNS trigger LANGUAGE plpgsql AS \$verify\$ BEGIN IF NEW.event_id='$crash_event_id'::uuid THEN PERFORM pg_sleep(4); END IF; RETURN NEW; END; \$verify\$; CREATE TRIGGER verify_reclaim_before_effect BEFORE INSERT ON ai_event_effects FOR EACH ROW EXECUTE FUNCTION verify_reclaim_before_effect();" >/dev/null
crash_barrier_installed=true
compose up -d --force-recreate --no-deps --no-build ai-service >/dev/null
crash_reclaimed_state=''
for _ in {1..100}; do
  crash_reclaimed_state="$(postgres_query "SELECT json_build_object('status', status, 'tokenReplaced', claim_token IS NOT NULL AND claim_token <> '$crash_stale_claim_token'::uuid, 'attemptCount', attempt_count)::text FROM ai_event_dedup WHERE payload->>'eventId'='$crash_event_id';")"
  if printf '%s' "$crash_reclaimed_state" | jq -e '.status == "processing" and .tokenReplaced == true and .attemptCount == 0' >/dev/null 2>&1; then
    break
  fi
  sleep 0.1
done
printf '%s' "$crash_reclaimed_state" | jq -e '.status == "processing" and .tokenReplaced == true' >/dev/null || fail 'did not observe the replacement claim before effect settlement'
crash_stale_update="$(compose exec -T ai-service pnpm --filter @dianping/ai-service exec node --import tsx --input-type=module --eval '
  import { PostgresEventDedupStore } from "/workspace/packages/ai-core/src/runtime/postgres-event-dedup-store.ts";
  async function main() {
    const store = new PostgresEventDedupStore({ connectionString: process.env.AI_LEDGER_DATABASE_URL });
    try {
      try {
        await store.succeed({ eventId: process.argv[1], token: process.argv[2] }, new Date().toISOString());
        throw new Error("stale production succeed unexpectedly accepted");
      } catch (error) {
        if (error?.code !== "event_claim_lost") throw error;
        console.log(JSON.stringify({ updatedRows: 0, code: "event_claim_lost", method: "PostgresEventDedupStore.succeed" }));
      }
    } finally { await store.close(); }
  }
  void main().catch((error) => { console.error(error instanceof Error ? error.name + ": " + error.message : "stale claim probe failed"); process.exitCode = 1; });
' "kernel.event_self_check:$crash_event_id" "$crash_stale_claim_token")"
printf '%s' "$crash_stale_update" | jq -e '.updatedRows == 0 and .code == "event_claim_lost"' >/dev/null || fail 'production stale claimant was not rejected during replacement processing'
wait_for_health ai-service
remove_crash_barrier
crash_service_needs_recovery=false
crash_restart_policy="$(docker --context "$DOCKER_CONTEXT" inspect --format '{{.HostConfig.RestartPolicy.Name}}' "$(compose ps -q ai-service)")"
[[ "$crash_restart_policy" = 'unless-stopped' ]] || fail 'recreated ai-service did not restore its compose restart policy'

crash_main_final="$crash_post_kill_queue"
crash_dlq_final="$crash_dlq_baseline"
crash_main_delta='{}'
crash_dlq_delta='{}'
crash_async_runs='[]'
crash_final_state=''
for _ in {1..60}; do
  crash_main_final="$(rabbit_queue_snapshot "$ai_queue_name")"
  crash_dlq_final="$(rabbit_queue_snapshot "$ai_dlq_name")"
  crash_main_delta="$(rabbit_queue_delta "$crash_main_baseline" "$crash_main_final")"
  crash_dlq_delta="$(rabbit_queue_delta "$crash_dlq_baseline" "$crash_dlq_final")"
  crash_async_runs="$(async_runs_for_event "$crash_event_id")"
  crash_final_state="$(postgres_query "SELECT json_build_object('status', status, 'attemptCount', attempt_count, 'claimToken', claim_token::text, 'processedAt', processed_at, 'rows', COUNT(*) OVER ())::text FROM ai_event_dedup WHERE payload->>'eventId'='$crash_event_id';")"
  if printf '%s' "$crash_main_final" | jq -e '.messages == 0 and .consumers == 1' >/dev/null 2>&1 && \
      printf '%s' "$crash_main_delta" | jq -e '.deliver >= 2 and .ack == 1 and .redeliver >= 1' >/dev/null 2>&1 && \
      printf '%s' "$crash_dlq_delta" | jq -e '.messages == 0' >/dev/null 2>&1 && \
      printf '%s' "$crash_async_runs" | jq -e 'length == 2 and any(.status == "failed" and .errorCode == "run_recovered_after_restart") and any(.status == "completed" and .outcome == "processed")' >/dev/null 2>&1 && \
      [[ -n "$crash_final_state" ]] && printf '%s' "$crash_final_state" | jq -e '.status == "processed" and .attemptCount == 0 and .claimToken == null and .processedAt != null and .rows == 1' >/dev/null 2>&1; then
    break
  fi
  sleep 1
done
printf '%s' "$crash_main_final" | jq -e '.messages == 0 and .consumers == 1' >/dev/null || fail 'main Rabbit queue did not drain after crash reclaim'
printf '%s' "$crash_main_delta" | jq -e '.deliver >= 2 and .ack == 1 and .redeliver >= 1' >/dev/null || fail 'RabbitMQ did not redeliver and acknowledge the original crashed delivery'
printf '%s' "$crash_dlq_delta" | jq -e '.messages == 0' >/dev/null || fail 'crash reclaim unexpectedly changed the broker DLQ depth'
printf '%s' "$crash_async_runs" | jq -e 'length == 2 and any(.status == "failed" and .errorCode == "run_recovered_after_restart") and any(.status == "completed" and .outcome == "processed")' >/dev/null || fail 'crash reclaim did not recover the interrupted run and complete the redelivery run'
[[ -n "$crash_final_state" ]] && printf '%s' "$crash_final_state" | jq -e '.status == "processed" and .attemptCount == 0 and .claimToken == null and .processedAt != null and .rows == 1' >/dev/null || fail 'crash-reclaimed event did not converge to one processed row'
printf '%s' "$crash_stale_update" | jq -e '.updatedRows == 0' >/dev/null || fail 'stale claimant was able to mutate the crash-reclaimed event'
crash_effect_state="$(postgres_query "SELECT json_build_object('rows', COUNT(*), 'eventType', MIN(event_type))::text FROM ai_event_effects WHERE event_id='$crash_event_id'::uuid;")"
printf '%s' "$crash_effect_state" | jq -e '.rows == 1 and .eventType == "kernel.self_check"' >/dev/null || fail 'crash redelivery duplicated the idempotent handler side effect'

ai_event_ack_before="$(printf '%s' "$duplicate_main_baseline" | jq '.stats.ack')"
ai_event_ack_after="$(printf '%s' "$duplicate_main_final" | jq '.stats.ack')"
ai_event_ack_delta="$(printf '%s' "$duplicate_main_delta" | jq '.ack')"
jq -n \
  --argjson firstPublish "$kernel_publish_first" \
  --argjson duplicatePublish "$kernel_publish_second" \
  --argjson asyncRuns "$duplicate_async_runs" \
  --argjson dedup "$event_dedup_state" \
  --argjson processedCount "$observable_processed_count" \
  --argjson duplicateCount "$observable_duplicate_count" \
  --argjson handlerEffect "$observable_effect_state" \
  --argjson duplicateMainBaseline "$duplicate_main_baseline" \
  --argjson duplicateMainFinal "$duplicate_main_final" \
  --argjson duplicateMainDelta "$duplicate_main_delta" \
  --argjson duplicateDlqBaseline "$duplicate_dlq_baseline" \
  --argjson duplicateDlqFinal "$duplicate_dlq_final" \
  --argjson duplicateDlqDelta "$duplicate_dlq_delta" \
  --argjson duplicateDlqEventCount "$duplicate_dlq_event_count" \
  --arg unmatchedEventId "$unmatched_event_id" \
  --argjson unmatchedPublish "$unmatched_publish" \
  --argjson unmatchedPostgres "$unmatched_postgres" \
  --argjson unmatchedMainBaseline "$unmatched_main_baseline" \
  --argjson unmatchedMainFinal "$unmatched_main_final" \
  --argjson unmatchedMainDelta "$unmatched_main_delta" \
  --argjson unmatchedDlqBaseline "$unmatched_dlq_baseline" \
  --argjson unmatchedDlqFinal "$unmatched_dlq_final" \
  --argjson unmatchedDlqDelta "$unmatched_dlq_delta" \
  --argjson unmatchedDlqEventCount "$unmatched_dlq_event_count" \
  --arg crashEventId "$crash_event_id" \
  --argjson crashPublish "$crash_publish" \
  --argjson crashPreKillState "$crash_pre_kill_state" \
  --argjson crashPreKillRuns "$crash_pre_kill_runs" \
  --argjson crashPreKillQueue "$crash_pre_kill_queue" \
  --argjson crashPostKillQueue "$crash_post_kill_queue" \
  --argjson crashExpiredState "$crash_expired_state" \
  --argjson crashBarrierCancellation "$crash_barrier_cancellation" \
  --arg crashRestartPolicy "$crash_restart_policy" \
  --argjson crashAsyncRuns "$crash_async_runs" \
  --argjson crashFinalState "$crash_final_state" \
  --argjson crashStaleClaimantUpdate "$crash_stale_update" \
  --argjson crashReplacementClaim "$crash_reclaimed_state" \
  --argjson crashHandlerEffect "$crash_effect_state" \
  --argjson crashMainBaseline "$crash_main_baseline" \
  --argjson crashMainFinal "$crash_main_final" \
  --argjson crashMainDelta "$crash_main_delta" \
  --argjson crashDlqBaseline "$crash_dlq_baseline" \
  --argjson crashDlqFinal "$crash_dlq_final" \
  --argjson crashDlqDelta "$crash_dlq_delta" \
  '{
    redaction: "tokens, verification codes, HMAC signatures, Rabbit credentials, and admin secrets omitted",
    duplicateDelivery: {
      firstPublish: $firstPublish,
      duplicatePublish: $duplicatePublish,
      asyncRuns: $asyncRuns,
      postgresDedup: $dedup,
      observableProcessWitness: {
        processedRunCount: $processedCount,
        duplicateRunCount: $duplicateCount,
        dedupRowCount: $dedup.rows,
        durableHandlerEffect: $handlerEffect
      },
      mainQueue: {baseline: $duplicateMainBaseline, final: $duplicateMainFinal, delta: $duplicateMainDelta},
      dlq: {baseline: $duplicateDlqBaseline, final: $duplicateDlqFinal, delta: $duplicateDlqDelta, matchingEventMessages: $duplicateDlqEventCount}
    },
    unmatchedEvent: {
      eventId: $unmatchedEventId,
      publish: $unmatchedPublish,
      postgres: $unmatchedPostgres,
      mainQueue: {baseline: $unmatchedMainBaseline, final: $unmatchedMainFinal, delta: $unmatchedMainDelta},
      dlq: {baseline: $unmatchedDlqBaseline, final: $unmatchedDlqFinal, delta: $unmatchedDlqDelta, matchingEventMessages: $unmatchedDlqEventCount}
    },
    crashLeaseReclaim: {
      eventId: $crashEventId,
      method: "targeted_postgres_barrier_then_sigkill_and_broker_redelivery",
      publish: $crashPublish,
      beforeCrash: {
        ledger: ($crashPreKillState | .hasClaimToken = (.claimToken != null) | del(.claimToken)),
        asyncRuns: $crashPreKillRuns,
        queue: $crashPreKillQueue
      },
      afterCrash: {
        queue: $crashPostKillQueue,
        expiredClaim: ($crashExpiredState | .hasClaimToken = (.claimToken != null) | del(.claimToken)),
        artificialBarrierCancellation: $crashBarrierCancellation
      },
      restartPolicy: $crashRestartPolicy,
      asyncRuns: $crashAsyncRuns,
      finalLedgerState: $crashFinalState,
      staleClaimantUpdate: $crashStaleClaimantUpdate,
      replacementClaim: $crashReplacementClaim,
      durableHandlerEffect: $crashHandlerEffect,
      mainQueue: {baseline: $crashMainBaseline, final: $crashMainFinal, delta: $crashMainDelta},
      dlq: {baseline: $crashDlqBaseline, final: $crashDlqFinal, delta: $crashDlqDelta}
    }
  }' > "$RUN_DIR/ai-rabbit-side-effects.json"

mcp_anonymous_body_file="$(mktemp)"
mcp_anonymous_list_status="$(curl --silent --show-error --max-time 30 -o "$mcp_anonymous_body_file" -w '%{http_code}' -X POST \
  -H 'accept: application/json, text/event-stream' \
  -H 'content-type: application/json' \
  -H 'mcp-protocol-version: 2025-06-18' \
  --data '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}' \
  "$ai_base_url/mcp")"
[[ "$mcp_anonymous_list_status" = '401' ]] || fail 'anonymous MCP tools/list did not return HTTP 401'
printf '%s' "$(<"$mcp_anonymous_body_file")" | jq -e '.error.code == "unauthenticated"' >/dev/null || fail 'anonymous MCP tools/list did not return unauthenticated'
mcp_anonymous_call_status="$(curl --silent --show-error --max-time 30 -o "$mcp_anonymous_body_file" -w '%{http_code}' -X POST \
  -H 'accept: application/json, text/event-stream' \
  -H 'content-type: application/json' \
  -H 'mcp-protocol-version: 2025-06-18' \
  --data '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"user_sign_count","arguments":{}}}' \
  "$ai_base_url/mcp")"
[[ "$mcp_anonymous_call_status" = '401' ]] || fail 'anonymous MCP tools/call did not return HTTP 401'
printf '%s' "$(<"$mcp_anonymous_body_file")" | jq -e '.error.code == "unauthenticated"' >/dev/null || fail 'anonymous MCP tools/call did not return unauthenticated'
rm -f "$mcp_anonymous_body_file"

mcp_response="$(ai_authenticated_request "$token" -X POST \
  -H 'accept: application/json, text/event-stream' \
  -H 'content-type: application/json' \
  -H 'mcp-protocol-version: 2025-06-18' \
  --data '{"jsonrpc":"2.0","id":3,"method":"tools/list","params":{}}' \
  "$ai_base_url/mcp")"
printf '%s' "$mcp_response" | jq -e '.result.tools | length > 10' >/dev/null || fail 'MCP tools/list returned an incomplete catalog'
printf '%s' "$mcp_response" | jq -e '.result.tools | any(.name == "shop_detail" and .inputSchema.type == "object")' >/dev/null || fail 'MCP shop_detail schema is invalid'
printf '%s' "$mcp_response" | jq -e '.result.tools | any(.name == "voucher_seckill_buy" and .annotations.readOnlyHint == false)' >/dev/null || fail 'MCP write permission annotation is missing'
printf '%s' "$mcp_response" | jq -e '.result.tools | all(.name != "rate_limit_status")' >/dev/null || fail 'user MCP exposed arbitrary rate-limit identifier lookup'
printf '%s\n' "$mcp_response" > "$RUN_DIR/mcp-tools.json"

mcp_call_response="$(ai_authenticated_request "$token" -X POST \
  -H 'accept: application/json, text/event-stream' \
  -H 'content-type: application/json' \
  -H 'mcp-protocol-version: 2025-06-18' \
  --data '{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"user_sign_count","arguments":{}}}' \
  "$ai_base_url/mcp")"
printf '%s' "$mcp_call_response" | jq -e '.result.isError != true and (.result.content[0].text | fromjson | .success == true)' >/dev/null || fail 'authenticated MCP tools/call did not reach the user-scoped Java endpoint'
printf '%s\n' "$mcp_call_response" > "$RUN_DIR/mcp-user-tool-call.json"

mcp_write_stock_before="$(mysql_query 'SELECT stock FROM hmdp.tb_seckill_voucher WHERE voucher_id=202;')"
mcp_write_orders_before="$(mysql_query 'SELECT COUNT(*) FROM hmdp.tb_voucher_order WHERE user_id=2003 AND voucher_id=202;')"
mcp_write_response="$(ai_authenticated_request "$token" -X POST \
  -H 'accept: application/json, text/event-stream' \
  -H 'content-type: application/json' \
  -H 'mcp-protocol-version: 2025-06-18' \
  --data '{"jsonrpc":"2.0","id":5,"method":"tools/call","params":{"name":"voucher_seckill_buy","arguments":{"voucherId":"202"}}}' \
  "$ai_base_url/mcp")"
printf '%s' "$mcp_write_response" | jq -e '.result.isError == true and (.result.content[0].text | contains("requires human approval and cannot execute directly"))' >/dev/null || fail 'direct MCP write call was not blocked by HITL policy'
mcp_write_stock_after="$(mysql_query 'SELECT stock FROM hmdp.tb_seckill_voucher WHERE voucher_id=202;')"
mcp_write_orders_after="$(mysql_query 'SELECT COUNT(*) FROM hmdp.tb_voucher_order WHERE user_id=2003 AND voucher_id=202;')"
[[ "$mcp_write_stock_after" = "$mcp_write_stock_before" && "$mcp_write_orders_after" = "$mcp_write_orders_before" ]] || fail 'HITL-blocked MCP write changed MySQL state'
printf '%s\n' "$mcp_write_response" > "$RUN_DIR/mcp-write-hitl-block.json"

drill_start="$(admin_request -X POST -H 'content-type: application/json' --data '{"action":"start_drill","durationMs":60000}' "$ai_base_url/api/v1/ai/ops/degradation")"
printf '%s' "$drill_start" | jq -e '.drillActive == true and .degraded == true and .reason == "manual_drill"' >/dev/null || fail 'AI degradation drill did not start'
drill_stop="$(admin_request -X POST -H 'content-type: application/json' --data '{"action":"stop_drill"}' "$ai_base_url/api/v1/ai/ops/degradation")"
printf '%s' "$drill_stop" | jq -e '.drillActive == false' >/dev/null || fail 'AI degradation drill did not stop'

postgres_run="$(postgres_query "SELECT json_build_object('id', id::text, 'sceneId', scene_id, 'strategy', strategy, 'status', status)::text FROM ai_runs WHERE id='$run_id'::uuid;")"
postgres_event_count="$(postgres_query "SELECT COUNT(*) FROM ai_run_events WHERE run_id='$run_id'::uuid;" | tr -d '[:space:]')"
[[ -n "$postgres_run" && "$postgres_event_count" -gt 0 ]] || fail 'AI run or events are missing from PostgreSQL'
{
  printf 'run=%s\n' "$postgres_run"
  printf 'event_count=%s\n' "$postgres_event_count"
  printf 'replay_cursor=%s\n' "$first_event_id"
  printf 'replay_event_count=%s\n' "$replay_event_count"
  printf 'rabbit_event_dedup=%s\n' "$event_dedup_state"
  printf 'rabbit_async_runs=%s\n' "$duplicate_async_runs"
  printf 'rabbit_processed_run_count=%s\n' "$observable_processed_count"
  printf 'rabbit_duplicate_run_count=%s\n' "$observable_duplicate_count"
  printf 'unmatched_event_postgres=%s\n' "$unmatched_postgres"
  printf 'crash_window_pre_kill_state=%s\n' "$(printf '%s' "$crash_pre_kill_state" | jq -c '.hasClaimToken = (.claimToken != null) | del(.claimToken)')"
  printf 'crash_window_expired_state=%s\n' "$(printf '%s' "$crash_expired_state" | jq -c '.hasClaimToken = (.claimToken != null) | del(.claimToken)')"
  printf 'crash_window_async_runs=%s\n' "$crash_async_runs"
  printf 'crash_window_final_state=%s\n' "$crash_final_state"
  printf 'crash_window_stale_claimant_update=%s\n' "$crash_stale_update"
  printf 'mcp_write_stock_before=%s\n' "$mcp_write_stock_before"
  printf 'mcp_write_stock_after=%s\n' "$mcp_write_stock_after"
  printf 'mcp_write_orders_before=%s\n' "$mcp_write_orders_before"
  printf 'mcp_write_orders_after=%s\n' "$mcp_write_orders_after"
} > "$RUN_DIR/ai-postgres-side-effects.txt"

logout_response="$(authenticated_request "$token" -X POST "$java_base_url/user/logout")"
assert_success "$logout_response" 'AI verification logout'

jq -n \
  --arg capturedAt "$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
  --arg identifier "$identifier" \
  --argjson me "$me_response" \
  --argjson health "$health_response" \
  --argjson scenes "$scenes_response" \
  --argjson run "$run_response" \
  --argjson xray "$xray_response" \
  --arg replayCursor "$first_event_id" \
  --argjson replayEventCount "$replay_event_count" \
  --argjson drillStart "$drill_start" \
  --argjson drillStop "$drill_stop" \
  '{capturedAt: $capturedAt, redaction: "verification code, user token, HMAC signature, and admin token intentionally omitted", auth: {identifier: $identifier, codeReturned: true, tokenReturned: true, me: $me}, health: $health, scenes: $scenes, run: $run, xray: $xray, replay: {cursor: $replayCursor, eventCountAfterCursor: $replayEventCount}, degradation: {start: $drillStart, stop: $drillStop}}' \
  > "$RUN_DIR/ai-http-transcripts.json"

if ! compose logs --no-color ai-service | grep -E 'ai-service listening|error|Error' > "$RUN_DIR/ai-service-observed-logs.txt"; then
  printf 'No error log lines were observed; service startup was healthy.\n' > "$RUN_DIR/ai-service-observed-logs.txt"
fi

{
  printf 'status=passed\n'
  printf 'run_id=%s\n' "$run_id"
  printf 'scene_id=kernel.self_check\n'
  printf 'strategy=fast_tool_route\n'
  printf 'mcp_tool_count=%s\n' "$(printf '%s' "$mcp_response" | jq '.result.tools | length')"
  printf 'postgres_event_count=%s\n' "$postgres_event_count"
  printf 'replay_event_count=%s\n' "$replay_event_count"
  printf 'rabbit_event_dedup_status=%s\n' "$(printf '%s' "$event_dedup_state" | jq -r '.status')"
  printf 'rabbit_event_processed_run_count=%s\n' "$observable_processed_count"
  printf 'rabbit_event_duplicate_run_count=%s\n' "$observable_duplicate_count"
  printf 'rabbit_event_ack_count=%s\n' "$ai_event_ack_after"
  printf 'rabbit_event_ack_delta=%s\n' "$ai_event_ack_delta"
  printf 'rabbit_durable_handler_effect_rows=%s\n' "$(printf '%s' "$observable_effect_state" | jq '.rows')"
  printf 'rabbit_unmatched_main_ack_delta=%s\n' "$(printf '%s' "$unmatched_main_delta" | jq '.ack')"
  printf 'rabbit_unmatched_main_redeliver_delta=%s\n' "$(printf '%s' "$unmatched_main_delta" | jq '.redeliver')"
  printf 'rabbit_unmatched_dlq_message_delta=%s\n' "$(printf '%s' "$unmatched_dlq_delta" | jq '.messages')"
  printf 'rabbit_crash_window_main_ack_delta=%s\n' "$(printf '%s' "$crash_main_delta" | jq '.ack')"
  printf 'rabbit_crash_window_main_redeliver_delta=%s\n' "$(printf '%s' "$crash_main_delta" | jq '.redeliver')"
  printf 'rabbit_crash_window_dlq_message_delta=%s\n' "$(printf '%s' "$crash_dlq_delta" | jq '.messages')"
  printf 'rabbit_hard_crash_observed=true\n'
  printf 'rabbit_expired_lease_reclaimed=true\n'
  printf 'rabbit_crash_window_attempt_count=%s\n' "$(printf '%s' "$crash_final_state" | jq '.attemptCount')"
  printf 'rabbit_stale_claimant_updated_rows=%s\n' "$(printf '%s' "$crash_stale_update" | jq '.updatedRows')"
  printf 'mcp_write_hitl_blocked=true\n'
  printf 'degradation_drill_stopped=true\n'
} > "$RUN_DIR/ai-drive-summary.txt"

record_exit driveAiKernel 0
trap - EXIT
printf '%s\n' "$RUN_DIR"

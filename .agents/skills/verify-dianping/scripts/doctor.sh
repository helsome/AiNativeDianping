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

on_exit() {
  local code=$?
  record_exit doctor "$code"
}
trap on_exit EXIT

expected_services=6
expected_ports=(3306 5432 5672 6379 8081 8082 15672)
web_health='null'
if [[ -f "$RUN_DIR/web-launch.json" ]]; then
  expected_services=7
  expected_ports+=(3000)
  web_health="$(curl --fail --silent --show-error --max-time 10 http://127.0.0.1:3000/health)"
  printf '%s' "$web_health" | jq -e '.status == "ok" and .service == "web"' >/dev/null || fail 'web health response is invalid'
fi
[[ "$(project_container_count)" = "$expected_services" ]] || fail "expected $expected_services verification containers"

services="$(compose_ps_json | jq '[.[] | {service: .Service, state: .State, health: .Health, publishers: .Publishers}]')"
all_healthy="$(printf '%s' "$services" | jq '[.[] | select(.state != "running" or .health != "healthy")] | length == 0')"
[[ "$(printf '%s' "$services" | jq 'length')" = "$expected_services" ]] || fail "doctor did not resolve exactly $expected_services services"
[[ "$all_healthy" = "true" ]] || fail "one or more services are not healthy"

published_ports="$(printf '%s' "$services" | jq '[.[] | .publishers[]? | select(.PublishedPort > 0) | {url: .URL, port: .PublishedPort}]')"
unexpected_bindings="$(printf '%s' "$published_ports" | jq '[.[] | select(.url != "127.0.0.1")] | length')"
[[ "$(printf '%s' "$published_ports" | jq 'length')" = "${#expected_ports[@]}" ]] || fail "doctor expected exactly ${#expected_ports[@]} published ports"
[[ "$unexpected_bindings" = "0" ]] || fail "one or more host ports are not loopback-only"
for expected_port in "${expected_ports[@]}"; do
  found="$(printf '%s' "$published_ports" | jq --argjson port "$expected_port" '[.[] | select(.port == $port)] | length')"
  [[ "$found" = "1" ]] || fail "expected published port is missing or duplicated: $expected_port"
done

java_status="$(curl --silent --show-error --output /dev/null --write-out '%{http_code}' http://127.0.0.1:8081/shop-type/list)"
[[ "$java_status" = "200" ]] || fail "Java readiness endpoint returned HTTP $java_status"
ai_health_file="$(mktemp)"
ai_status="$(curl --silent --show-error --output "$ai_health_file" --write-out '%{http_code}' http://127.0.0.1:8082/health)"
ai_health="$(<"$ai_health_file")"
rm -f "$ai_health_file"
[[ "$ai_status" = '200' ]] || fail "AI readiness endpoint returned HTTP $ai_status"
printf '%s' "$ai_health" | jq -e '.status == "ok" and .scenes >= 1 and ([.dependencies[] | select(.status != "up")] | length == 0)' >/dev/null || fail 'AI dependency readiness is incomplete'

mysql_version="$(mysql_query 'SELECT VERSION();')"
mysql_counts="$(mysql_query "SELECT JSON_OBJECT('users', (SELECT COUNT(*) FROM hmdp.tb_user), 'shops', (SELECT COUNT(*) FROM hmdp.tb_shop), 'blogs', (SELECT COUNT(*) FROM hmdp.tb_blog), 'seckillVouchers', (SELECT COUNT(*) FROM hmdp.tb_seckill_voucher));")"
postgres_version="$(postgres_query 'SHOW server_version;' | tr -d '[:space:]')"
postgres_tables="$(postgres_query "SELECT COUNT(*) FROM information_schema.tables WHERE table_schema='public';" | tr -d '[:space:]')"
redis_version="$(compose exec -T redis redis-cli INFO server | tr -d '\r' | grep '^redis_version:' | cut -d: -f2)"
geo_members="$(redis_command ZCARD shop:geo:1)"
seckill_stock="$(redis_command GET seckill:stock:202)"
rabbitmq_version="$(compose exec -T rabbitmq rabbitmq-diagnostics -q version | tr -d '[:space:]')"
ai_event_queue="$(curl --silent --show-error --max-time 30 --user 'dianping:dianping-dev' 'http://127.0.0.1:15672/api/queues/%2F/dianping.ai.events')"
ai_event_dlq="$(curl --silent --show-error --max-time 30 --user 'dianping:dianping-dev' 'http://127.0.0.1:15672/api/queues/%2F/dianping.ai.events.dlq')"
auth_dev_mode=false
if compose exec -T dianping-java env | grep -qx 'HMDP_DEV_RETURN_CODE=true'; then
  auth_dev_mode=true
fi

[[ "$postgres_tables" -ge 7 ]] || fail "PostgreSQL ledger schema is incomplete"
[[ "$geo_members" -gt 0 ]] || fail "Redis GEO warmup is missing"
[[ -n "$seckill_stock" ]] || fail "Redis seckill stock warmup is missing"
[[ "$auth_dev_mode" = "true" ]] || fail "verification-code return mode is not enabled"
printf '%s' "$ai_event_queue" | jq -e '.durable == true and .consumers == 1' >/dev/null || fail 'AI event worker queue is not durable or has no consumer'
printf '%s' "$ai_event_dlq" | jq -e '.durable == true' >/dev/null || fail 'AI event dead-letter queue is not durable'

java_container="$(compose ps -q dianping-java)"
java_image="$(docker --context "$DOCKER_CONTEXT" inspect "$java_container" --format '{{.Image}}')"
ai_container="$(compose ps -q ai-service)"
ai_image="$(docker --context "$DOCKER_CONTEXT" inspect "$ai_container" --format '{{.Image}}')"

doctor_json="$(jq -n \
  --arg checkedAt "$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
  --arg dockerContext "$DOCKER_CONTEXT" \
  --arg composeProject "$COMPOSE_PROJECT" \
  --argjson services "$services" \
  --argjson webHealth "$web_health" \
  --argjson publishedPorts "$published_ports" \
  --arg javaImage "$java_image" \
  --argjson javaStatus "$java_status" \
  --arg aiImage "$ai_image" \
  --argjson aiStatus "$ai_status" \
  --argjson aiHealth "$ai_health" \
  --arg mysqlVersion "$mysql_version" \
  --argjson mysqlCounts "$mysql_counts" \
  --arg postgresVersion "$postgres_version" \
  --argjson postgresTables "$postgres_tables" \
  --arg redisVersion "$redis_version" \
  --argjson geoMembers "$geo_members" \
  --argjson seckillStock "$seckill_stock" \
  --arg rabbitmqVersion "$rabbitmq_version" \
  --argjson aiEventQueue "$ai_event_queue" \
  --argjson aiEventDlq "$ai_event_dlq" \
  --argjson authDevMode "$auth_dev_mode" \
  '{checkedAt: $checkedAt, dockerContext: $dockerContext, composeProject: $composeProject, services: $services, web: $webHealth, publishedPorts: $publishedPorts, java: {httpStatus: $javaStatus, image: $javaImage}, aiService: {httpStatus: $aiStatus, image: $aiImage, health: $aiHealth}, mysql: {version: $mysqlVersion, counts: $mysqlCounts}, postgres: {version: $postgresVersion, publicTables: $postgresTables}, redis: {version: $redisVersion, geoType1Members: $geoMembers, seckill202Stock: $seckillStock}, rabbitmq: {version: $rabbitmqVersion, aiEventQueue: {name: $aiEventQueue.name, durable: $aiEventQueue.durable, consumers: $aiEventQueue.consumers, messages: $aiEventQueue.messages}, aiEventDlq: {name: $aiEventDlq.name, durable: $aiEventDlq.durable, messages: $aiEventDlq.messages}}, auth: {devCodeReturnEnabled: $authDevMode}}')"

printf '%s\n' "$doctor_json" > "$RUN_DIR/doctor.json"
printf '%s\n' "$doctor_json"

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
  record_exit driveJavaBaseline "$code"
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

publisher_identifier='demo.publisher@dianping.local'
follower_identifier='13800138000'
base_url='http://127.0.0.1:8081'

publisher_code_response="$(curl --silent --show-error --max-time 30 -X POST --get --data-urlencode "phone=$publisher_identifier" "$base_url/user/code")"
assert_success "$publisher_code_response" 'publisher verification code request'
publisher_rate_limit_response="$(curl --silent --show-error --max-time 30 -X POST --get --data-urlencode "phone=$publisher_identifier" "$base_url/user/code")"
printf '%s' "$publisher_rate_limit_response" | jq -e '.success == false and (.errorMsg | contains("1分钟"))' >/dev/null || fail "publisher repeat code request was not rate-limited: $publisher_rate_limit_response"
follower_code_response="$(curl --silent --show-error --max-time 30 -X POST --get --data-urlencode "phone=$follower_identifier" "$base_url/user/code")"
assert_success "$follower_code_response" 'follower verification code request'
publisher_code="$(printf '%s' "$publisher_code_response" | jq -er '.data')"
follower_code="$(printf '%s' "$follower_code_response" | jq -er '.data')"

publisher_login="$(curl --silent --show-error --max-time 30 -X POST -H 'content-type: application/json' --data "{\"phone\":\"$publisher_identifier\",\"code\":\"$publisher_code\"}" "$base_url/user/login")"
follower_login="$(curl --silent --show-error --max-time 30 -X POST -H 'content-type: application/json' --data "{\"phone\":\"$follower_identifier\",\"code\":\"$follower_code\"}" "$base_url/user/login")"
assert_success "$publisher_login" 'publisher login'
assert_success "$follower_login" 'follower login'
publisher_token="$(printf '%s' "$publisher_login" | jq -er '.data')"
follower_token="$(printf '%s' "$follower_login" | jq -er '.data')"

publisher_me="$(authenticated_request "$publisher_token" "$base_url/user/me")"
follower_me="$(authenticated_request "$follower_token" "$base_url/user/me")"
assert_success "$publisher_me" 'publisher identity lookup'
assert_success "$follower_me" 'follower identity lookup'
[[ "$(printf '%s' "$publisher_me" | jq -r '.data.id')" = '2001' ]] || fail 'publisher identity mismatch'
[[ "$(printf '%s' "$follower_me" | jq -r '.data.id')" = '2002' ]] || fail 'follower identity mismatch'

geo_response="$(curl --silent --show-error --max-time 30 "$base_url/shop/of/type?typeId=1&current=1&x=120.150120&y=30.334100")"
assert_success "$geo_response" 'GEO shop query'
geo_result_count="$(printf '%s' "$geo_response" | jq '.data | length')"
[[ "$geo_result_count" -ge 1 && "$geo_result_count" -le 10 ]] || fail "GEO page size must be between 1 and 10, got $geo_result_count"
printf '%s' "$geo_response" | jq -e '
  [.data[].distance] as $distances
  | ($distances | all(. != null and type == "number"))
    and ([range(1; $distances | length) | $distances[.] >= $distances[. - 1]] | all)
' >/dev/null || fail 'GEO distances are missing or not ordered nearest-first'
geo_exhausted_response="$(curl --silent --show-error --max-time 30 "$base_url/shop/of/type?typeId=1&current=999&x=120.150120&y=30.334100")"
assert_success "$geo_exhausted_response" 'exhausted GEO page query'
printf '%s' "$geo_exhausted_response" | jq -e '.data == []' >/dev/null || fail 'exhausted GEO page should be empty'

missing_shop_first="$(curl --silent --show-error --max-time 30 "$base_url/shop/999999")"
missing_shop_second="$(curl --silent --show-error --max-time 30 "$base_url/shop/999999")"
printf '%s' "$missing_shop_first" | jq -e '.success == false' >/dev/null || fail 'missing shop should return a business failure'
printf '%s' "$missing_shop_second" | jq -e '.success == false' >/dev/null || fail 'cached missing shop should return a business failure'
empty_cache_exists="$(redis_command EXISTS cache:shop:999999)"
empty_cache_length="$(redis_command STRLEN cache:shop:999999)"
empty_cache_ttl="$(redis_command TTL cache:shop:999999)"
[[ "$empty_cache_exists" = '1' && "$empty_cache_length" = '0' && "$empty_cache_ttl" -gt 0 ]] || fail 'empty-value cache proof failed'

sign_before="$(authenticated_request "$follower_token" "$base_url/user/sign/count")"
assert_success "$sign_before" 'sign count before write'
[[ "$(printf '%s' "$sign_before" | jq -r '.data')" = '0' ]] || fail "fresh verification user should have sign count 0: $sign_before"
sign_write="$(authenticated_request "$follower_token" -X POST "$base_url/user/sign")"
assert_success "$sign_write" 'sign write'
sign_after="$(authenticated_request "$follower_token" "$base_url/user/sign/count")"
assert_success "$sign_after" 'sign count after write'
[[ "$(printf '%s' "$sign_after" | jq -r '.data')" = '1' ]] || fail "sign count should transition to 1: $sign_after"

blog_create_first="$(authenticated_request "$publisher_token" -X POST -H 'content-type: application/json' --data '{"shopId":101,"title":"verify-dianping Feed page 1 oldest","images":"/imgs/blogs/wave0-food.jpg","content":"First cursor-pagination verification post."}' "$base_url/blog")"
assert_success "$blog_create_first" 'first blog creation'
created_blog_id_first="$(printf '%s' "$blog_create_first" | jq -er '.data | tostring')"
sleep 1
blog_create_second="$(authenticated_request "$publisher_token" -X POST -H 'content-type: application/json' --data '{"shopId":101,"title":"verify-dianping Feed page 1 middle","images":"/imgs/blogs/wave0-food.jpg","content":"Second cursor-pagination verification post."}' "$base_url/blog")"
assert_success "$blog_create_second" 'second blog creation'
created_blog_id_second="$(printf '%s' "$blog_create_second" | jq -er '.data | tostring')"
sleep 1
blog_create_third="$(authenticated_request "$publisher_token" -X POST -H 'content-type: application/json' --data '{"shopId":101,"title":"verify-dianping Feed page 1 newest","images":"/imgs/blogs/wave0-food.jpg","content":"Third cursor-pagination verification post."}' "$base_url/blog")"
assert_success "$blog_create_third" 'third blog creation'
created_blog_id_third="$(printf '%s' "$blog_create_third" | jq -er '.data | tostring')"

feed_first_page="$(authenticated_request "$follower_token" "$base_url/blog/of/follow?lastId=9999999999999&offset=0")"
assert_success "$feed_first_page" 'follower Feed first page'
printf '%s' "$feed_first_page" | jq -e \
  --arg newest "$created_blog_id_third" \
  --arg middle "$created_blog_id_second" \
  '.data.list | length == 2 and (map(.id | tostring) == [$newest, $middle])' >/dev/null || fail 'Feed first page is not newest-first with exactly two expected blogs'
feed_min_time="$(printf '%s' "$feed_first_page" | jq -er '.data.minTime | tostring')"
feed_offset="$(printf '%s' "$feed_first_page" | jq -er '.data.offset | tostring')"
feed_second_page="$(authenticated_request "$follower_token" "$base_url/blog/of/follow?lastId=$feed_min_time&offset=$feed_offset")"
assert_success "$feed_second_page" 'follower Feed second page'
printf '%s' "$feed_second_page" | jq -e --arg oldest "$created_blog_id_first" '.data.list | length == 1 and (.[0].id | tostring) == $oldest' >/dev/null || fail 'Feed second page did not return the remaining oldest blog exactly once'
feed_ids="$(jq -n \
  --argjson first "$feed_first_page" \
  --argjson second "$feed_second_page" \
  '[($first.data.list[]?.id | tostring), ($second.data.list[]?.id | tostring)]')"
[[ "$(printf '%s' "$feed_ids" | jq 'length')" = '3' && "$(printf '%s' "$feed_ids" | jq 'unique | length')" = '3' ]] || fail 'Feed cursor pages contain duplicate or missing blog IDs'

redis_stock_before="$(redis_command GET seckill:stock:202)"
mysql_stock_before="$(mysql_query 'SELECT stock FROM hmdp.tb_seckill_voucher WHERE voucher_id=202;')"
[[ "$redis_stock_before" = '5' && "$mysql_stock_before" = '5' ]] || fail 'voucher 202 must start with stock 5 in Redis and MySQL'

seckill_idempotency_key='verify-wave2-user-2002-voucher-202'
seckill_first="$(authenticated_request "$follower_token" -X POST -H "X-Idempotency-Key: $seckill_idempotency_key" "$base_url/voucher-order/seckill/202")"
assert_success "$seckill_first" 'first keyed seckill order'
order_id="$(printf '%s' "$seckill_first" | jq -er '.data | tostring')"
seckill_same_key_retry="$(authenticated_request "$follower_token" -X POST -H "X-Idempotency-Key: $seckill_idempotency_key" "$base_url/voucher-order/seckill/202")"
assert_success "$seckill_same_key_retry" 'same-key seckill retry'
retry_order_id="$(printf '%s' "$seckill_same_key_retry" | jq -er '.data | tostring')"
[[ "$retry_order_id" = "$order_id" ]] || fail "same idempotency key returned a different order: first=$order_id retry=$retry_order_id"
seckill_duplicate="$(authenticated_request "$follower_token" -X POST "$base_url/voucher-order/seckill/202")"
printf '%s' "$seckill_duplicate" | jq -e '.success == false and .errorMsg == "该用户重复下单"' >/dev/null || fail "unkeyed duplicate order was not rejected: $seckill_duplicate"

order_count='0'
for _ in {1..30}; do
  order_count="$(mysql_query 'SELECT COUNT(*) FROM hmdp.tb_voucher_order WHERE user_id=2002 AND voucher_id=202;')"
  [[ "$order_count" = '1' ]] && break
  sleep 1
done
[[ "$order_count" = '1' ]] || fail 'asynchronous voucher order did not reach MySQL'

order_state="$(mysql_query "SELECT JSON_OBJECT('orderId', CAST(id AS CHAR), 'userId', user_id, 'voucherId', voucher_id) FROM hmdp.tb_voucher_order WHERE user_id=2002 AND voucher_id=202 LIMIT 1;")"
mysql_stock_after="$(mysql_query 'SELECT stock FROM hmdp.tb_seckill_voucher WHERE voucher_id=202;')"
redis_stock_after="$(redis_command GET seckill:stock:202)"
redis_order_marker="$(redis_command SISMEMBER seckill:order:202 2002)"
redis_idempotency_order="$(redis_command GET "seckill:idem:202:2002:$seckill_idempotency_key")"
outbox_message_exists="$(redis_command EXISTS "seckill:outbox:message:$order_id")"
outbox_pending_score="$(redis_command ZSCORE seckill:outbox:pending "$order_id")"
unique_index_columns="$(mysql_query "SELECT GROUP_CONCAT(column_name ORDER BY seq_in_index SEPARATOR ',') FROM information_schema.statistics WHERE table_schema='hmdp' AND table_name='tb_voucher_order' AND index_name='uk_voucher_order_user_voucher' AND non_unique=0;")"
[[ "$mysql_stock_after" = '4' && "$redis_stock_after" = '4' && "$redis_order_marker" = '1' ]] || fail 'seckill stock or user-marker side effects are inconsistent'
[[ "$redis_idempotency_order" = "$order_id" ]] || fail 'Redis idempotency result does not contain the authoritative order ID'
[[ "$outbox_message_exists" = '0' && -z "$outbox_pending_score" ]] || fail 'confirmed seckill publication left a pending Redis outbox record'
[[ "$unique_index_columns" = 'user_id,voucher_id' ]] || fail "voucher-order uniqueness boundary is missing or malformed: $unique_index_columns"

rabbit_state=''
for _ in {1..30}; do
  rabbit_state="$(curl --silent --show-error --max-time 30 --user 'dianping:dianping-dev' 'http://127.0.0.1:15672/api/queues/%2F/seckillQueue')"
  rabbit_ack="$(printf '%s' "$rabbit_state" | jq -r '.message_stats.ack // 0')"
  [[ "$rabbit_ack" -ge 1 ]] && break
  sleep 1
done
printf '%s' "$rabbit_state" | jq -e '.messages == 0 and .consumers == 10 and (.message_stats.publish // 0) >= 1 and (.message_stats.deliver // 0) >= 1 and (.message_stats.ack // 0) >= 1' >/dev/null || fail 'RabbitMQ publish/deliver/ack proof failed'

follower_logout="$(authenticated_request "$follower_token" -X POST "$base_url/user/logout")"
publisher_logout="$(authenticated_request "$publisher_token" -X POST "$base_url/user/logout")"
assert_success "$follower_logout" 'follower logout'
assert_success "$publisher_logout" 'publisher logout'
logout_body_file="$(mktemp)"
logout_status="$(authenticated_request "$follower_token" -o "$logout_body_file" -w '%{http_code}' "$base_url/user/me")"
logout_body="$(<"$logout_body_file")"
rm -f "$logout_body_file"
logout_redis_exists="$(printf 'EXISTS login:token:%s\n' "$follower_token" | compose exec -T redis redis-cli -n 6 --raw)"
[[ "$logout_status" = '401' && "$logout_redis_exists" = '0' ]] || fail 'follower logout did not invalidate HTTP and Redis state'
publisher_logout_status="$(authenticated_request "$publisher_token" -o /dev/null -w '%{http_code}' "$base_url/user/me")"
publisher_logout_redis_exists="$(printf 'EXISTS login:token:%s\n' "$publisher_token" | compose exec -T redis redis-cli -n 6 --raw)"
[[ "$publisher_logout_status" = '401' && "$publisher_logout_redis_exists" = '0' ]] || fail 'publisher logout did not invalidate HTTP and Redis state'

http_transcripts="$(jq -n \
  --arg capturedAt "$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
  --arg publisherIdentifier "$publisher_identifier" \
  --arg followerIdentifier "$follower_identifier" \
  --argjson publisherRateLimit "$publisher_rate_limit_response" \
  --argjson publisherMe "$publisher_me" \
  --argjson followerMe "$follower_me" \
  --argjson geo "$geo_response" \
  --argjson geoExhausted "$geo_exhausted_response" \
  --argjson missingFirst "$missing_shop_first" \
  --argjson missingSecond "$missing_shop_second" \
  --argjson signBefore "$sign_before" \
  --argjson signWrite "$sign_write" \
  --argjson signAfter "$sign_after" \
  --argjson blogCreateFirst "$blog_create_first" \
  --argjson blogCreateSecond "$blog_create_second" \
  --argjson blogCreateThird "$blog_create_third" \
  --argjson feedFirst "$feed_first_page" \
  --argjson feedSecond "$feed_second_page" \
  --argjson seckillFirst "$seckill_first" \
  --argjson seckillSameKeyRetry "$seckill_same_key_retry" \
  --argjson seckillDuplicate "$seckill_duplicate" \
  --argjson followerLogout "$follower_logout" \
  --argjson publisherLogout "$publisher_logout" \
  --argjson logoutStatus "$logout_status" \
  --argjson publisherLogoutStatus "$publisher_logout_status" \
  --arg logoutBody "$logout_body" \
  '{capturedAt: $capturedAt, redaction: "verification codes and bearer tokens intentionally omitted", auth: {email: {identifier: $publisherIdentifier, codeReturned: true, repeatWithinOneMinute: $publisherRateLimit, tokenReturned: true, me: $publisherMe}, phone: {identifier: $followerIdentifier, codeReturned: true, tokenReturned: true, me: $followerMe}}, geo: {firstPage: $geo, exhaustedPage: $geoExhausted}, missingShop: {first: $missingFirst, cached: $missingSecond}, sign: {before: $signBefore, write: $signWrite, after: $signAfter}, feed: {created: [$blogCreateFirst, $blogCreateSecond, $blogCreateThird], firstPage: $feedFirst, secondPage: $feedSecond}, seckill: {first: $seckillFirst, sameKeyRetry: $seckillSameKeyRetry, unkeyedDuplicate: $seckillDuplicate}, logout: {follower: $followerLogout, publisher: $publisherLogout, oldTokenMe: {httpStatus: $logoutStatus, body: $logoutBody}, redisTokenExists: 0, publisherOldTokenMe: {httpStatus: $publisherLogoutStatus}, publisherRedisTokenExists: 0}}')"
printf '%s\n' "$http_transcripts" > "$RUN_DIR/http-transcripts.json"

{
  printf 'order=%s\n' "$order_state"
  printf 'mysql_stock_before=%s\n' "$mysql_stock_before"
  printf 'mysql_stock_after=%s\n' "$mysql_stock_after"
  printf 'order_count=%s\n' "$order_count"
  printf 'voucher_order_unique_index_columns=%s\n' "$unique_index_columns"
  printf 'created_blog_ids=%s,%s,%s\n' "$created_blog_id_first" "$created_blog_id_second" "$created_blog_id_third"
  printf 'feed_cursor_min_time=%s\n' "$feed_min_time"
  printf 'feed_cursor_offset=%s\n' "$feed_offset"
} > "$RUN_DIR/db-side-effects.txt"

{
  printf 'geo_type1_members=%s\n' "$(redis_command ZCARD shop:geo:1)"
  printf 'geo_first_page_count=%s\n' "$geo_result_count"
  printf 'geo_exhausted_page_count=0\n'
  printf 'empty_cache_exists=%s\n' "$empty_cache_exists"
  printf 'empty_cache_length=%s\n' "$empty_cache_length"
  printf 'empty_cache_ttl_seconds=%s\n' "$empty_cache_ttl"
  printf 'seckill_stock_before=%s\n' "$redis_stock_before"
  printf 'seckill_stock_after=%s\n' "$redis_stock_after"
  printf 'seckill_user_2002_marker=%s\n' "$redis_order_marker"
  printf 'seckill_idempotency_order=%s\n' "$redis_idempotency_order"
  printf 'seckill_outbox_message_exists=%s\n' "$outbox_message_exists"
  printf 'seckill_outbox_pending_score=%s\n' "${outbox_pending_score:-absent}"
  printf 'logout_token_exists=%s\n' "$logout_redis_exists"
} > "$RUN_DIR/redis-side-effects.txt"

printf '%s' "$rabbit_state" | jq '{name, messages, consumers, messageStats: {publish: .message_stats.publish, deliver: .message_stats.deliver, ack: .message_stats.ack}}' > "$RUN_DIR/rabbitmq-side-effects.json"
if ! compose logs --no-color dianping-java | grep -E 'Startup warmup complete|发送消息|接收到消息|扣减库存' > "$RUN_DIR/java-observed-logs.txt"; then
  printf 'No matching warmup or asynchronous-order log lines were observed.\n' > "$RUN_DIR/java-observed-logs.txt"
fi

{
  printf 'status=passed\n'
  printf 'order_id=%s\n' "$order_id"
  printf 'same_key_retry_order_id=%s\n' "$retry_order_id"
  printf 'created_blog_ids=%s,%s,%s\n' "$created_blog_id_first" "$created_blog_id_second" "$created_blog_id_third"
  printf 'feed_pages=2\n'
  printf 'journeys=auth-rate-limit,geo-pagination,empty-cache,sign,feed-cursor,seckill-idempotency,logout\n'
} > "$RUN_DIR/drive-summary.txt"

printf '%s\n' "$RUN_DIR"

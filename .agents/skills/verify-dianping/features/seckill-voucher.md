# Seckill voucher ordering

## Sub-features

- Local token-bucket admission before Lua eligibility checks and stock mutation; idempotency lookup may occur first.
- Lua atomic checks for configuration, begin/end window, stock, and one-user-one-order.
- Redis stock decrement and user order marker on successful eligibility.
- Optional `X-Idempotency-Key` scoped by voucher and user: a same-key retry returns the original decimal-string order ID, including authoritative MySQL recovery after the short Redis result expires.
- Redis message outbox before confirmed RabbitMQ publication; failed publication remains pending for scheduled replay with the same order ID and bytes.
- RabbitMQ asynchronous persistence into `tb_voucher_order` with a MySQL `UNIQUE(user_id,voucher_id)` boundary and CAS stock decrement.
- Transactional `order.created` domain-event outbox and user-visible order/status query routes.
- Startup and periodic active-voucher reconciliation that uses `SETNX` and never resets consumed Redis stock.

## How to get to it (user POV)

1. Log in as seeded user `13800138000`.
2. Call `POST /voucher-order/seckill/202` with the user token and a stable `X-Idempotency-Key`.
3. Retry with the same key and receive the same order ID; an unkeyed later request still returns `该用户重复下单`.
4. Read the asynchronously persisted order through `GET /voucher-order/<orderId>` or `/voucher-order/of/me`.
5. If publication outcome is explicitly uncertain, reconcile by order ID instead of blindly submitting a new key.

## Driving it with HTTP and Docker

On fresh verification volumes, `launch.sh` requires Redis stock `5` for voucher `202`. `drive-java-baseline.sh` submits the first order and same-key retry through HTTP, requires the same order ID, then proves the unkeyed duplicate rejection. It polls MySQL for exactly one `(user_id=2002, voucher_id=202)` row, requires Redis and MySQL stock to both become `4`, checks the Redis idempotency result and order marker, verifies the unique-index shape, and requires the confirmed Redis outbox to be clear. RabbitMQ `publish`, `deliver`, and `ack` counters must be nonzero while queue depth returns to `0`.

Evidence is split across `http-transcripts.json`, `db-side-effects.txt`, `redis-side-effects.txt`, `rabbitmq-side-effects.json`, and `java-observed-logs.txt`. Broker-down retention and same-event recovery are additionally preserved in the Issue #4 fault-injection evidence.

## Gotchas

- Persistence is asynchronous. Poll the source of truth; do not treat the immediate HTTP order ID as proof that MySQL committed.
- The baseline consumes the only allowed order for user `2002`; rerun only after cleanup creates fresh verification volumes.
- A stable idempotency key represents one logical request. Do not use a new key to retry an uncertain result.
- Voucher `203` is future-dated and is useful for a `秒杀尚未开始` check, but the baseline keeps one deterministic core journey.
- Expired/inactive vouchers are intentionally not warmed. Do not inject Redis keys in a normal proof run.
- The queue has confirmed publication and outbox replay, but no DLQ declaration yet; this map does not claim DLQ behavior.

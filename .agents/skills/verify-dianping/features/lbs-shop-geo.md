# LBS shop GEO and cache

## Sub-features

- Warm `shop:geo:<typeId>` from MySQL coordinates during Java startup.
- Return shops within 5 km ordered by distance, ten results per page, with a `distance` field.
- Return an empty page when the requested GEO offset equals or exceeds the available result count.
- Cache a missing shop as the empty string with a short TTL so repeated misses do not hit MySQL or throw a Redis null-value error.

## How to get to it (user POV)

- Nearby shops: `GET /shop/of/type?typeId=1&current=1&x=120.150120&y=30.334100`.
- Missing shop: call `GET /shop/999999` twice.
- The endpoint is public; no bearer token is required.

## Driving it with HTTP and Docker

`launch.sh` requires `ZCARD shop:geo:1 > 0` before readiness. `drive-java-baseline.sh` requires page 1 to contain 1–10 shops, every distance to be numeric and nondecreasing, and `current=999` to return an empty array. It calls the missing ID twice and proves `cache:shop:999999` exists, has `STRLEN 0`, and has a positive TTL. HTTP responses go to `http-transcripts.json`; Redis observations go to `redis-side-effects.txt`.

## Gotchas

- `current` is one-based. Do not use `0` or negative pages.
- Distance is in metres and depends on the exact longitude/latitude pair; assert ordering/presence rather than a brittle exact floating-point value.
- A business response saying the shop is absent is expected. HTTP `500`, a Redis serialization error, or a missing empty-cache key is a failure.
- GEO warmup readiness is stronger than container health; do not drive before `launch.sh` completes.

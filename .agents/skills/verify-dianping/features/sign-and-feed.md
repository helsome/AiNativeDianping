# Sign-in and follower Feed

## Sub-features

- Store the current user's monthly sign-in state in a Redis Bitmap.
- Return `0` for a user with no bitmap and count consecutive signed days without null dereferences.
- Push a newly published blog ID into every follower's Redis ZSET inbox.
- Read the scrolling Feed with score/offset pagination and preserve ZSET order in SQL using `ORDER BY FIELD`.

## How to get to it (user POV)

1. Log in as follower `13800138000`; call `GET /user/sign/count`, `POST /user/sign`, then `GET /user/sign/count` again.
2. Log in as publisher `demo.publisher@dianping.local`; create three posts through `POST /blog`.
3. As the follower, call `GET /blog/of/follow?lastId=9999999999999&offset=0`, then pass the returned `minTime` and `offset` to the next request.

Seed data already makes user `2002` follow user `2001`.

## Driving it with HTTP and Docker

After `launch.sh` creates fresh disposable Redis volumes, `drive-java-baseline.sh` requires the sign count to transition exactly `0 → 1`. It creates three posts one second apart, requires page 1 to contain the newest two in order, follows the returned `minTime + offset` cursor, and requires page 2 to contain the remaining oldest post. Across both pages all three IDs must appear exactly once. Actions and responses are recorded in `http-transcripts.json`; inserted IDs and the cursor are recorded in `db-side-effects.txt`.

## Gotchas

- Sign keys are month-scoped and use the Java container's UTC time in the verification stack.
- Reusing volumes can make the initial sign count nonzero and the voucher already ordered; v1 deliberately removes verification volumes in cleanup.
- Feed `lastId` is a millisecond score upper bound, not a blog ID. The next page must reuse the returned `minTime` and `offset`. While the minimum score still equals the request maximum, the service accumulates the prior offset; moving to an older score resets it. `drive-feed-pagination.mjs` publishes 12 real posts concurrently and proves six pages without duplicate/missing IDs. Three equal-score pages and the older-score reset are separately proven by `BlogFeedPaginationTest`, because HTTP publishing cannot force equal timestamps.
- An empty Feed is valid only before a followed publisher posts or after the cursor is exhausted. Missing, duplicated, or reordered IDs across the two proof pages are failures.

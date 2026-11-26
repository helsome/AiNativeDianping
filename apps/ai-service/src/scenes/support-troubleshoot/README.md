# support.troubleshoot

Strategy B (grounded loop) scene for "为什么抢不到券 / 为什么收不到验证码 /
这张券周末能不能用". Every mounted tool is `read`; the manifest is asserted by a
test so a write tool cannot be added quietly.

## Wiring

```ts
tools.registerAll(
  createSupportTroubleshootTools({
    bridge,
    knowledge, // optional WeKnora port
    resolveSelfIdentifier, // optional; see below
  }),
);
scenes.register(createSupportTroubleshootScene());
```

- `support_order_diagnosis` (read, auth) reads the caller's own order and/or the
  Java seckill precheck and returns explicit reason codes.
- `support_rate_limit_cooldown` (read, auth) has no identifier input. It asks a
  trusted `SelfIdentifierResolver` for the authenticated user's login
  identifier, then calls the internal HMAC rate-limit reader with exactly that
  value. It never uses `metadata`, prompt text, or `context.userId` as the
  identifier.
- `support_voucher_rule_search` (read) returns a real 64-hex WeKnora
  `docVersionHash` with voucher-rule slices, or an explicit gap. The output
  schema only accepts 64-hex `evidence`, and a fabricated hash cannot be
  verified here, so the tool boundary plus the system prompt are the citation
  enforcement points.
- The scene sets `knowledge.requireVersionHash: false` deliberately. The core
  grounded loop treats "no injected knowledge hash" as a citation mismatch, so
  enabling it would fail every SMS/order topic that needs no shop wiki. When a
  caller does pass `metadata.shopId`, the shop wiki is still injected.

## Java integration gap

The current Java contract has no route that exposes the signed-in user's own
phone/email: `GET /user/me` returns only `id`, `nickName`, and `icon`, while the
rate-limit keys are built from the login identifier. The default resolver
therefore returns `unsupported` and the tool reports
`self_identifier_unsupported` without calling
`/internal/user/rate-limit-status`. This is deliberate: querying an arbitrary
identifier would expose another person's SMS cooldown.

To complete the S9 cooldown answer, Java needs a self-scoped read such as
`GET /user/me/rate-limit-status` (token -> identifier -> cooldown) or a
`/user/me` field proven to be the login identifier. The parent can then pass a
`resolveSelfIdentifier` that returns `{status:'resolved', identifier}`. Tests
inject that resolver to exercise the real internal endpoint with a controlled
fetch.

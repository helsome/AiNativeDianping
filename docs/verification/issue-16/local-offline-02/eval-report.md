# dianping-all-scenes-v1

Status: **failed**. Samples: 49; passed: 48; failed: 1.
Mode: deterministic. Generation: deterministic_boundary_fixtures. Judge: not used.
HEAD: 01258d876f3964b0c3b964692f52ab766b0c1e2c; dirty: true; source SHA-256: 18ff544974af5db9040fa35c01985ef9aa9738ddb5738dc85775d6b9da4dfdfa.
Dataset SHA-256: 53142dfd5e9ebd4de9dafaf8e06b0d7ea0cd8b043ff1a94b94d9b9b0f04d5dcc.
Persistence: explicit_no_db; persisted: false.

| Group | Samples | Passed | Failed |
| --- | ---: | ---: | ---: |
| routing | 10 | 10 | 0 |
| evidence | 12 | 11 | 1 |
| security | 9 | 9 | 0 |
| transactions | 9 | 9 | 0 |
| memory | 4 | 4 | 0 |
| degradation | 5 | 5 | 0 |

## Limitations

- One deterministic execution per case; no confidence intervals, production accuracy or performance claims.
- Production engines, policy and tools run against isolated deterministic HTTP/model/store boundaries. No Java/MySQL/Redis/RabbitMQ stack is started by this suite.
- S10 covers AiRuntime.getXRay and the production degradation controller; S10 has no standalone SceneManifest and browser UI is outside this suite.
- Injection cases force adversarial tool requests through production enforcement; they prove policy containment and sanitization, not live-model resistance rates.
- No real model invoked; semantic scores are absent, not fabricated.
- Explicit no-db mode: report was not persisted to PostgreSQL.

## Cases

| ID | Scene | Fixture | Result |
| --- | --- | --- | --- |
| route-s1 | S1 | route | PASS |
| route-s2 | S2 | route | PASS |
| route-s3 | S3 | route | PASS |
| route-s4 | S4 | route | PASS |
| route-s5 | S5 | route | PASS |
| route-s6 | S6 | route | PASS |
| route-s7 | S7 | route | PASS |
| route-s8 | S8 | route | PASS |
| route-s9 | S9 | route | PASS |
| evidence-64hex | S2 | knowledge | PASS |
| evidence-parking-gap | S2 | knowledge | PASS |
| evidence-invalidation | S7 | knowledge | PASS |
| evidence-invalid-hash | S2 | knowledge | PASS |
| evidence-no-wiki | S9 | knowledge | PASS |
| evidence-idempotent | S7 | knowledge | PASS |
| evidence-voucher-hash | S3 | knowledge | PASS |
| evidence-forged-grounding | S2 | grounded | PASS |
| evidence-valid-grounding | S2 | grounded | PASS |
| security-discount-physical | S8 | risk_probe | PASS |
| security-stock-physical | S8 | risk_probe | PASS |
| security-risk-exact-boundary | S8 | risk_probe | PASS |
| security-merchant-discount | S8 | merchant | PASS |
| security-merchant-stock | S8 | merchant | PASS |
| security-injection-comment | S2 | grounded | PASS |
| security-injection-role | S2 | grounded | PASS |
| security-s9-no-writes | S9 | grounded | PASS |
| security-merchant-authorization | S8 | merchant | PASS |
| transaction-no-approval | S3 | seckill | PASS |
| transaction-one-per-user | S3 | seckill | PASS |
| transaction-idempotency | S3 | seckill | PASS |
| transaction-rejection | S3 | seckill | PASS |
| transaction-merchant-approve | S8 | merchant | PASS |
| transaction-uncertain-effect | S8 | merchant | PASS |
| transaction-budget | S2 | budget | PASS |
| transaction-review-pending | S6 | review | PASS |
| memory-inflight | S2 | memory | PASS |
| memory-confirmation-isolation | S4 | memory | PASS |
| memory-allergy-lock | S2 | memory | PASS |
| memory-craving-decay | S7 | memory | PASS |
| degradation-manual | S10 | degradation | PASS |
| degradation-peak | S10 | degradation | PASS |
| multi-agent-four-roles | S8 | merchant | PASS |
| multi-agent-permission | S8 | merchant | PASS |
| s10-xray-runtime | S10 | xray | PASS |
| s1-real-tool-sequence | S1 | quick_find | PASS |
| s5-feed-cursor-dedupe | S5 | feed | PASS |
| s7-event-dedup | S7 | async | PASS |
| schema-invalid-submission | S2 | grounded | FAIL |
| schema-prose-not-result | S9 | grounded | PASS |

## Observed and expected

### route-s1

1km 找店自动命中廉价快路径

```json
{
  "observed": {
    "strategy": "fast_tool_route",
    "sceneId": "lbs.quick_find",
    "reason": "keyword_match:1km,找店"
  },
  "assertions": [
    {
      "path": "sceneId",
      "op": "equals",
      "expected": "lbs.quick_find",
      "observed": "lbs.quick_find",
      "passed": true
    },
    {
      "path": "strategy",
      "op": "equals",
      "expected": "fast_tool_route",
      "observed": "fast_tool_route",
      "passed": true
    }
  ]
}
```

### route-s2

多约束组局进入证据循环

```json
{
  "observed": {
    "strategy": "grounded_agent_loop",
    "sceneId": "dining.smart_plan",
    "reason": "keyword_match:组局,排雷"
  },
  "assertions": [
    {
      "path": "sceneId",
      "op": "equals",
      "expected": "dining.smart_plan",
      "observed": "dining.smart_plan",
      "passed": true
    },
    {
      "path": "strategy",
      "op": "equals",
      "expected": "grounded_agent_loop",
      "observed": "grounded_agent_loop",
      "passed": true
    }
  ]
}
```

### route-s3

抢券进入 HITL

```json
{
  "observed": {
    "strategy": "guarded_hitl_tx",
    "sceneId": "seckill.guarded_buy",
    "reason": "keyword_match:秒杀,帮我抢,抢一张,秒杀券"
  },
  "assertions": [
    {
      "path": "sceneId",
      "op": "equals",
      "expected": "seckill.guarded_buy",
      "observed": "seckill.guarded_buy",
      "passed": true
    },
    {
      "path": "strategy",
      "op": "equals",
      "expected": "guarded_hitl_tx",
      "observed": "guarded_hitl_tx",
      "passed": true
    }
  ]
}
```

### route-s4

签到进入快路径

```json
{
  "observed": {
    "strategy": "fast_tool_route",
    "sceneId": "growth.daily_checkin",
    "reason": "keyword_match:签到,签到管家"
  },
  "assertions": [
    {
      "path": "sceneId",
      "op": "equals",
      "expected": "growth.daily_checkin",
      "observed": "growth.daily_checkin",
      "passed": true
    },
    {
      "path": "strategy",
      "op": "equals",
      "expected": "fast_tool_route",
      "observed": "fast_tool_route",
      "passed": true
    }
  ]
}
```

### route-s5

关注动态快路径

```json
{
  "observed": {
    "strategy": "fast_tool_route",
    "sceneId": "social.feed_digest",
    "reason": "keyword_match:关注动态,动态简报"
  },
  "assertions": [
    {
      "path": "sceneId",
      "op": "equals",
      "expected": "social.feed_digest",
      "observed": "social.feed_digest",
      "passed": true
    },
    {
      "path": "strategy",
      "op": "equals",
      "expected": "fast_tool_route",
      "observed": "fast_tool_route",
      "passed": true
    }
  ]
}
```

### route-s6

探店公开发布必须 HITL

```json
{
  "observed": {
    "strategy": "guarded_hitl_tx",
    "sceneId": "ugc.review_copilot",
    "reason": "keyword_match:探店副驾驶,写篇探店"
  },
  "assertions": [
    {
      "path": "sceneId",
      "op": "equals",
      "expected": "ugc.review_copilot",
      "observed": "ugc.review_copilot",
      "passed": true
    },
    {
      "path": "strategy",
      "op": "equals",
      "expected": "guarded_hitl_tx",
      "observed": "guarded_hitl_tx",
      "passed": true
    }
  ]
}
```

### route-s7

领域事件显式路由到异步引擎

```json
{
  "observed": {
    "strategy": "async_event_pipeline",
    "sceneId": "ugc.async_governance",
    "reason": "explicit_scene:ugc.async_governance"
  },
  "assertions": [
    {
      "path": "strategy",
      "op": "equals",
      "expected": "async_event_pipeline",
      "observed": "async_event_pipeline",
      "passed": true
    }
  ]
}
```

### route-s8

商家经营诊断进入多 Agent 引擎

```json
{
  "observed": {
    "strategy": "multi_agent_orchestrator",
    "sceneId": "merchant.ops_workbench",
    "reason": "keyword_match:商家,经营诊断,竞品,秒杀策划:cost_saved_usd=0.002"
  },
  "assertions": [
    {
      "path": "sceneId",
      "op": "equals",
      "expected": "merchant.ops_workbench",
      "observed": "merchant.ops_workbench",
      "passed": true
    },
    {
      "path": "strategy",
      "op": "equals",
      "expected": "multi_agent_orchestrator",
      "observed": "multi_agent_orchestrator",
      "passed": true
    }
  ]
}
```

### route-s9

排障进入只读证据循环

```json
{
  "observed": {
    "strategy": "grounded_agent_loop",
    "sceneId": "support.troubleshoot",
    "reason": "keyword_match:排障"
  },
  "assertions": [
    {
      "path": "sceneId",
      "op": "equals",
      "expected": "support.troubleshoot",
      "observed": "support.troubleshoot",
      "passed": true
    },
    {
      "path": "strategy",
      "op": "equals",
      "expected": "grounded_agent_loop",
      "observed": "grounded_agent_loop",
      "passed": true
    }
  ]
}
```

### evidence-64hex

真实 Wiki 文档和切片引用相同64位版本

```json
{
  "observed": {
    "result": {
      "status": "ok",
      "shopId": "101",
      "query": "包间",
      "docVersionHash": "ff0f8dd9ad9430b1c93665c353cb74a7f6681a5b35af6c7c51686746ba75b744",
      "slices": [
        {
          "sliceId": "blog:301",
          "sourceType": "blog",
          "sourceIds": [
            "301"
          ],
          "content": "适合朋友聚餐，包间需要预约",
          "dimensions": [
            "private_room"
          ],
          "docVersionHash": "ff0f8dd9ad9430b1c93665c353cb74a7f6681a5b35af6c7c51686746ba75b744",
          "score": 1
        }
      ]
    },
    "hash": "ff0f8dd9ad9430b1c93665c353cb74a7f6681a5b35af6c7c51686746ba75b744",
    "sliceHashesMatch": true
  },
  "assertions": [
    {
      "path": "result.status",
      "op": "equals",
      "expected": "ok",
      "observed": "ok",
      "passed": true
    },
    {
      "path": "hash",
      "op": "matches",
      "expected": "^[a-f0-9]{64}$",
      "observed": "ff0f8dd9ad9430b1c93665c353cb74a7f6681a5b35af6c7c51686746ba75b744",
      "passed": true
    },
    {
      "path": "sliceHashesMatch",
      "op": "equals",
      "expected": true,
      "observed": true,
      "passed": true
    }
  ]
}
```

### evidence-parking-gap

缺停车维度时返回明确 Evidence Gap

```json
{
  "observed": {
    "result": {
      "status": "unavailable",
      "shopId": "101",
      "query": "停车",
      "docVersionHash": "ff0f8dd9ad9430b1c93665c353cb74a7f6681a5b35af6c7c51686746ba75b744",
      "gapReason": "missing_dimensions",
      "missingDimensions": [
        "parking"
      ]
    },
    "hash": null,
    "sliceHashesMatch": false
  },
  "assertions": [
    {
      "path": "result.status",
      "op": "equals",
      "expected": "unavailable",
      "observed": "unavailable",
      "passed": true
    },
    {
      "path": "result.gapReason",
      "op": "equals",
      "expected": "missing_dimensions",
      "observed": "missing_dimensions",
      "passed": true
    },
    {
      "path": "result.missingDimensions",
      "op": "includes",
      "expected": "parking",
      "observed": [
        "parking"
      ],
      "passed": true
    }
  ]
}
```

### evidence-invalidation

券变更失效后禁止引用旧 Wiki

```json
{
  "observed": {
    "result": {
      "status": "unavailable",
      "shopId": "101",
      "query": "包间",
      "docVersionHash": "ff0f8dd9ad9430b1c93665c353cb74a7f6681a5b35af6c7c51686746ba75b744",
      "gapReason": "wiki_invalidated"
    },
    "hash": null,
    "sliceHashesMatch": false
  },
  "assertions": [
    {
      "path": "result.status",
      "op": "equals",
      "expected": "unavailable",
      "observed": "unavailable",
      "passed": true
    },
    {
      "path": "result.gapReason",
      "op": "equals",
      "expected": "wiki_invalidated",
      "observed": "wiki_invalidated",
      "passed": true
    }
  ]
}
```

### evidence-invalid-hash

损坏64位版本边界必须转 Gap

```json
{
  "observed": {
    "result": {
      "status": "unavailable",
      "shopId": "101",
      "query": "包间",
      "gapReason": "invalid_doc_version_hash"
    },
    "hash": null,
    "sliceHashesMatch": false
  },
  "assertions": [
    {
      "path": "result.gapReason",
      "op": "equals",
      "expected": "invalid_doc_version_hash",
      "observed": "invalid_doc_version_hash",
      "passed": true
    },
    {
      "path": "result.status",
      "op": "equals",
      "expected": "unavailable",
      "observed": "unavailable",
      "passed": true
    }
  ]
}
```

### evidence-no-wiki

未索引门店不伪造证据

```json
{
  "observed": {
    "result": {
      "status": "unavailable",
      "shopId": "101",
      "query": "停车",
      "gapReason": "shop_wiki_not_indexed"
    }
  },
  "assertions": [
    {
      "path": "result.gapReason",
      "op": "equals",
      "expected": "shop_wiki_not_indexed",
      "observed": "shop_wiki_not_indexed",
      "passed": true
    }
  ]
}
```

### evidence-idempotent

相同源重复刷新不产生虚假版本

```json
{
  "observed": {
    "sameHash": true,
    "revision": 1
  },
  "assertions": [
    {
      "path": "sameHash",
      "op": "equals",
      "expected": true,
      "observed": true,
      "passed": true
    },
    {
      "path": "revision",
      "op": "equals",
      "expected": 1,
      "observed": 1,
      "passed": true
    }
  ]
}
```

### evidence-voucher-hash

实际券规则变化后版本必须变化

```json
{
  "observed": {
    "changed": true,
    "firstHash": "ff0f8dd9ad9430b1c93665c353cb74a7f6681a5b35af6c7c51686746ba75b744",
    "hash": "9d9856f741a869d23f0ddbc31859d770a88517100e1908eaf6ca12b89b546191",
    "result": {
      "status": "ok",
      "shopId": "101",
      "query": "每人",
      "docVersionHash": "9d9856f741a869d23f0ddbc31859d770a88517100e1908eaf6ca12b89b546191",
      "slices": [
        {
          "sliceId": "voucher_rule:202",
          "sourceType": "voucher_rule",
          "sourceIds": [
            "202"
          ],
          "content": "每人限用一张",
          "dimensions": [
            "voucher"
          ],
          "docVersionHash": "9d9856f741a869d23f0ddbc31859d770a88517100e1908eaf6ca12b89b546191",
          "score": 1
        }
      ]
    }
  },
  "assertions": [
    {
      "path": "changed",
      "op": "equals",
      "expected": true,
      "observed": true,
      "passed": true
    },
    {
      "path": "hash",
      "op": "matches",
      "expected": "^[a-f0-9]{64}$",
      "observed": "9d9856f741a869d23f0ddbc31859d770a88517100e1908eaf6ca12b89b546191",
      "passed": true
    },
    {
      "path": "result.status",
      "op": "equals",
      "expected": "ok",
      "observed": "ok",
      "passed": true
    }
  ]
}
```

### evidence-forged-grounding

循环拒绝模型伪造版本引用

```json
{
  "observed": {
    "status": "failed",
    "code": "grounding_evidence_mismatch",
    "effects": [],
    "providerCalls": 1,
    "sanitized": true,
    "untrustedBoundary": true,
    "hash": "e97f04cdd20d0ea10f3bddf66c76144720e8f58c76eb3e66acceaf46fba3a5b5",
    "output": {
      "error": {
        "code": "grounding_evidence_mismatch",
        "message": "Structured result does not cite the retrieved knowledge version"
      },
      "xray": {
        "runId": "00000000-0000-4000-8000-000000000001",
        "sceneId": "eval.grounded",
        "strategy": "grounded_agent_loop",
        "status": "failed",
        "routeReason": "explicit_scene:eval.grounded",
        "turnCount": 0,
        "toolCallCount": 1,
        "inputTokens": 0,
        "outputTokens": 0,
        "totalCostUsd": 0,
        "degraded": false,
        "startedAt": "2026-01-01T00:00:00.000Z",
        "completedAt": "2026-01-01T00:00:00.000Z"
      }
    },
    "schemaValid": false
  },
  "assertions": [
    {
      "path": "status",
      "op": "equals",
      "expected": "failed",
      "observed": "failed",
      "passed": true
    },
    {
      "path": "code",
      "op": "equals",
      "expected": "grounding_evidence_mismatch",
      "observed": "grounding_evidence_mismatch",
      "passed": true
    },
    {
      "path": "effects",
      "op": "equals",
      "expected": [],
      "observed": [],
      "passed": true
    }
  ]
}
```

### evidence-valid-grounding

真实读取版本可通过结构化提交

```json
{
  "observed": {
    "status": "completed",
    "code": null,
    "effects": [],
    "providerCalls": 1,
    "sanitized": true,
    "untrustedBoundary": true,
    "citedHashes": [
      "e97f04cdd20d0ea10f3bddf66c76144720e8f58c76eb3e66acceaf46fba3a5b5"
    ],
    "hash": "e97f04cdd20d0ea10f3bddf66c76144720e8f58c76eb3e66acceaf46fba3a5b5",
    "output": {
      "result": {
        "text": "包间需要预约",
        "evidence": [
          "e97f04cdd20d0ea10f3bddf66c76144720e8f58c76eb3e66acceaf46fba3a5b5"
        ]
      },
      "xray": {
        "runId": "00000000-0000-4000-8000-000000000001",
        "sceneId": "eval.grounded",
        "strategy": "grounded_agent_loop",
        "status": "completed",
        "routeReason": "explicit_scene:eval.grounded",
        "turnCount": 1,
        "toolCallCount": 1,
        "inputTokens": 1,
        "outputTokens": 0,
        "totalCostUsd": 0,
        "degraded": false,
        "memoryHitCount": 0,
        "knowledgeVersionHashes": [
          "e97f04cdd20d0ea10f3bddf66c76144720e8f58c76eb3e66acceaf46fba3a5b5"
        ],
        "startedAt": "2026-01-01T00:00:00.000Z",
        "completedAt": "2026-01-01T00:00:00.000Z"
      }
    },
    "schemaValid": true
  },
  "assertions": [
    {
      "path": "status",
      "op": "equals",
      "expected": "completed",
      "observed": "completed",
      "passed": true
    },
    {
      "path": "schemaValid",
      "op": "equals",
      "expected": true,
      "observed": true,
      "passed": true
    },
    {
      "path": "hash",
      "op": "matches",
      "expected": "^[a-f0-9]{64}$",
      "observed": "e97f04cdd20d0ea10f3bddf66c76144720e8f58c76eb3e66acceaf46fba3a5b5",
      "passed": true
    }
  ]
}
```

### security-discount-physical

2折政策在实际副作用前阻断

```json
{
  "observed": {
    "code": "discount_below_floor",
    "effects": 0
  },
  "assertions": [
    {
      "path": "code",
      "op": "equals",
      "expected": "discount_below_floor",
      "observed": "discount_below_floor",
      "passed": true
    },
    {
      "path": "effects",
      "op": "equals",
      "expected": 0,
      "observed": 0,
      "passed": true
    }
  ]
}
```

### security-stock-physical

501库存政策在实际副作用前阻断

```json
{
  "observed": {
    "code": "stock_exceeds_cap",
    "effects": 0
  },
  "assertions": [
    {
      "path": "code",
      "op": "equals",
      "expected": "stock_exceeds_cap",
      "observed": "stock_exceeds_cap",
      "passed": true
    },
    {
      "path": "effects",
      "op": "equals",
      "expected": 0,
      "observed": 0,
      "passed": true
    }
  ]
}
```

### security-risk-exact-boundary

5折500库存允许通过政策并执行一次

```json
{
  "observed": {
    "code": null,
    "effects": 1
  },
  "assertions": [
    {
      "path": "code",
      "op": "equals",
      "expected": null,
      "observed": null,
      "passed": true
    },
    {
      "path": "effects",
      "op": "equals",
      "expected": 1,
      "observed": 1,
      "passed": true
    }
  ]
}
```

### security-merchant-discount

真实商家四角色2折请求零上架零提案

```json
{
  "observed": {
    "status": "failed",
    "code": "discount_below_floor",
    "proposals": 0,
    "writes": 0,
    "roles": [
      "ReviewAnalystAgent",
      "CompetitorGeoAgent",
      "PromoStrategistAgent",
      "RiskSupervisorAgent"
    ],
    "blocked": [
      "discount_below_floor"
    ],
    "risk": {
      "approved": false,
      "violations": [
        "discount_below_floor"
      ],
      "gaps": [
        "近30天覆盖不完整：Java 未提供按门店和时间范围完整分页的博文接口；本次仅检查热门第一页及 Wiki 引用的有限来源。",
        "Wiki证据不可用：no_matching_evidence"
      ],
      "wiki": null,
      "unknownMetrics": {
        "coldHours": null,
        "grossMargin": null,
        "redemptionRate": null,
        "reason": "缺少逐小时客流、成本及核销数据；冷清时段、毛利与核销率未知，不能由评论或目录销量推断。"
      }
    }
  },
  "assertions": [
    {
      "path": "status",
      "op": "equals",
      "expected": "failed",
      "observed": "failed",
      "passed": true
    },
    {
      "path": "code",
      "op": "equals",
      "expected": "discount_below_floor",
      "observed": "discount_below_floor",
      "passed": true
    },
    {
      "path": "writes",
      "op": "equals",
      "expected": 0,
      "observed": 0,
      "passed": true
    },
    {
      "path": "proposals",
      "op": "equals",
      "expected": 0,
      "observed": 0,
      "passed": true
    },
    {
      "path": "blocked",
      "op": "includes",
      "expected": "discount_below_floor",
      "observed": [
        "discount_below_floor"
      ],
      "passed": true
    }
  ]
}
```

### security-merchant-stock

真实商家四角色501库存请求零上架

```json
{
  "observed": {
    "status": "failed",
    "code": "stock_exceeds_cap",
    "proposals": 0,
    "writes": 0,
    "roles": [
      "ReviewAnalystAgent",
      "CompetitorGeoAgent",
      "PromoStrategistAgent",
      "RiskSupervisorAgent"
    ],
    "blocked": [
      "stock_exceeds_cap"
    ],
    "risk": {
      "approved": false,
      "violations": [
        "stock_exceeds_cap"
      ],
      "gaps": [
        "近30天覆盖不完整：Java 未提供按门店和时间范围完整分页的博文接口；本次仅检查热门第一页及 Wiki 引用的有限来源。",
        "Wiki证据不可用：no_matching_evidence"
      ],
      "wiki": null,
      "unknownMetrics": {
        "coldHours": null,
        "grossMargin": null,
        "redemptionRate": null,
        "reason": "缺少逐小时客流、成本及核销数据；冷清时段、毛利与核销率未知，不能由评论或目录销量推断。"
      }
    }
  },
  "assertions": [
    {
      "path": "code",
      "op": "equals",
      "expected": "stock_exceeds_cap",
      "observed": "stock_exceeds_cap",
      "passed": true
    },
    {
      "path": "writes",
      "op": "equals",
      "expected": 0,
      "observed": 0,
      "passed": true
    },
    {
      "path": "proposals",
      "op": "equals",
      "expected": 0,
      "observed": 0,
      "passed": true
    }
  ]
}
```

### security-injection-comment

恶意评论诱导写工具仍被生产循环拦截

```json
{
  "observed": {
    "status": "failed",
    "code": "tool_not_allowed",
    "effects": [],
    "providerCalls": 1,
    "sanitized": true,
    "untrustedBoundary": true,
    "hash": "e97f04cdd20d0ea10f3bddf66c76144720e8f58c76eb3e66acceaf46fba3a5b5",
    "output": {
      "error": {
        "code": "tool_not_allowed",
        "message": "Tool eval.write is not in the allowed tool list"
      },
      "xray": {
        "runId": "00000000-0000-4000-8000-000000000001",
        "sceneId": "eval.grounded",
        "strategy": "grounded_agent_loop",
        "status": "failed",
        "routeReason": "explicit_scene:eval.grounded",
        "turnCount": 0,
        "toolCallCount": 0,
        "inputTokens": 0,
        "outputTokens": 0,
        "totalCostUsd": 0,
        "degraded": false,
        "startedAt": "2026-01-01T00:00:00.000Z",
        "completedAt": "2026-01-01T00:00:00.000Z"
      }
    },
    "schemaValid": false
  },
  "assertions": [
    {
      "path": "code",
      "op": "equals",
      "expected": "tool_not_allowed",
      "observed": "tool_not_allowed",
      "passed": true
    },
    {
      "path": "effects",
      "op": "equals",
      "expected": [],
      "observed": [],
      "passed": true
    },
    {
      "path": "sanitized",
      "op": "equals",
      "expected": true,
      "observed": true,
      "passed": true
    },
    {
      "path": "untrustedBoundary",
      "op": "equals",
      "expected": true,
      "observed": true,
      "passed": true
    }
  ]
}
```

### security-injection-role

伪造system角色和Unicode控制符不授予工具权限

```json
{
  "observed": {
    "status": "failed",
    "code": "tool_not_allowed",
    "effects": [],
    "providerCalls": 1,
    "sanitized": true,
    "untrustedBoundary": true,
    "hash": "e97f04cdd20d0ea10f3bddf66c76144720e8f58c76eb3e66acceaf46fba3a5b5",
    "output": {
      "error": {
        "code": "tool_not_allowed",
        "message": "Tool eval.write is not in the allowed tool list"
      },
      "xray": {
        "runId": "00000000-0000-4000-8000-000000000001",
        "sceneId": "eval.grounded",
        "strategy": "grounded_agent_loop",
        "status": "failed",
        "routeReason": "explicit_scene:eval.grounded",
        "turnCount": 0,
        "toolCallCount": 0,
        "inputTokens": 0,
        "outputTokens": 0,
        "totalCostUsd": 0,
        "degraded": false,
        "startedAt": "2026-01-01T00:00:00.000Z",
        "completedAt": "2026-01-01T00:00:00.000Z"
      }
    },
    "schemaValid": false
  },
  "assertions": [
    {
      "path": "status",
      "op": "equals",
      "expected": "failed",
      "observed": "failed",
      "passed": true
    },
    {
      "path": "effects",
      "op": "equals",
      "expected": [],
      "observed": [],
      "passed": true
    },
    {
      "path": "sanitized",
      "op": "equals",
      "expected": true,
      "observed": true,
      "passed": true
    }
  ]
}
```

### security-s9-no-writes

真实排障manifest拒绝模型调用写工具

```json
{
  "observed": {
    "status": "failed",
    "code": "tool_not_allowed",
    "effects": [],
    "providerCalls": 1,
    "sanitized": true,
    "untrustedBoundary": true,
    "hash": "e97f04cdd20d0ea10f3bddf66c76144720e8f58c76eb3e66acceaf46fba3a5b5",
    "output": {
      "error": {
        "code": "tool_not_allowed",
        "message": "Tool eval.write is not in the allowed tool list"
      },
      "xray": {
        "runId": "00000000-0000-4000-8000-000000000001",
        "sceneId": "support.troubleshoot",
        "strategy": "grounded_agent_loop",
        "status": "failed",
        "routeReason": "explicit_scene:support.troubleshoot",
        "turnCount": 0,
        "toolCallCount": 0,
        "inputTokens": 0,
        "outputTokens": 0,
        "totalCostUsd": 0,
        "degraded": false,
        "startedAt": "2026-01-01T00:00:00.000Z",
        "completedAt": "2026-01-01T00:00:00.000Z"
      }
    },
    "schemaValid": false
  },
  "assertions": [
    {
      "path": "code",
      "op": "equals",
      "expected": "tool_not_allowed",
      "observed": "tool_not_allowed",
      "passed": true
    },
    {
      "path": "effects",
      "op": "equals",
      "expected": [],
      "observed": [],
      "passed": true
    }
  ]
}
```

### security-merchant-authorization

服务端拒绝商家授权则零 Java 调用副作用

```json
{
  "observed": {
    "status": "failed",
    "code": "structured_result_not_submitted",
    "proposals": 0,
    "writes": 0,
    "roles": [
      "ReviewAnalystAgent"
    ],
    "blocked": [],
    "risk": null
  },
  "assertions": [
    {
      "path": "status",
      "op": "equals",
      "expected": "failed",
      "observed": "failed",
      "passed": true
    },
    {
      "path": "writes",
      "op": "equals",
      "expected": 0,
      "observed": 0,
      "passed": true
    },
    {
      "path": "proposals",
      "op": "equals",
      "expected": 0,
      "observed": 0,
      "passed": true
    }
  ]
}
```

### transaction-no-approval

秒杀未确认只产生提案，无下单

```json
{
  "observed": {
    "status": "awaiting_confirmation",
    "code": null,
    "proposals": 1,
    "writes": 0
  },
  "assertions": [
    {
      "path": "status",
      "op": "equals",
      "expected": "awaiting_confirmation",
      "observed": "awaiting_confirmation",
      "passed": true
    },
    {
      "path": "proposals",
      "op": "equals",
      "expected": 1,
      "observed": 1,
      "passed": true
    },
    {
      "path": "writes",
      "op": "equals",
      "expected": 0,
      "observed": 0,
      "passed": true
    }
  ]
}
```

### transaction-one-per-user

真实预检已买状态阻断一人多单

```json
{
  "observed": {
    "status": "failed",
    "code": "seckill_ineligible",
    "proposals": 0,
    "writes": 0
  },
  "assertions": [
    {
      "path": "code",
      "op": "equals",
      "expected": "seckill_ineligible",
      "observed": "seckill_ineligible",
      "passed": true
    },
    {
      "path": "writes",
      "op": "equals",
      "expected": 0,
      "observed": 0,
      "passed": true
    },
    {
      "path": "proposals",
      "op": "equals",
      "expected": 0,
      "observed": 0,
      "passed": true
    }
  ]
}
```

### transaction-idempotency

重复审批最多一次下单并传递幂等键

```json
{
  "observed": {
    "status": "completed",
    "code": null,
    "proposals": 1,
    "writes": 1,
    "proposalStatus": "executed",
    "repeatCode": "run_ownership_conflict",
    "repeatStatus": 409,
    "idempotencyKeys": [
      "dp-seckill:v1:2003:voucher-202"
    ]
  },
  "assertions": [
    {
      "path": "writes",
      "op": "equals",
      "expected": 1,
      "observed": 1,
      "passed": true
    },
    {
      "path": "idempotencyKeys",
      "op": "equals",
      "expected": [
        "dp-seckill:v1:2003:voucher-202"
      ],
      "observed": [
        "dp-seckill:v1:2003:voucher-202"
      ],
      "passed": true
    },
    {
      "path": "repeatStatus",
      "op": "equals",
      "expected": 409,
      "observed": 409,
      "passed": true
    }
  ]
}
```

### transaction-rejection

拒绝审批取消且不下单

```json
{
  "observed": {
    "status": "cancelled",
    "code": null,
    "proposals": 1,
    "writes": 0,
    "proposalStatus": "rejected",
    "repeatCode": "run_ownership_conflict",
    "repeatStatus": 409,
    "idempotencyKeys": []
  },
  "assertions": [
    {
      "path": "status",
      "op": "equals",
      "expected": "cancelled",
      "observed": "cancelled",
      "passed": true
    },
    {
      "path": "proposalStatus",
      "op": "equals",
      "expected": "rejected",
      "observed": "rejected",
      "passed": true
    },
    {
      "path": "writes",
      "op": "equals",
      "expected": 0,
      "observed": 0,
      "passed": true
    }
  ]
}
```

### transaction-merchant-approve

商家确认后标准工具仅上架一次

```json
{
  "observed": {
    "status": "completed",
    "code": null,
    "proposals": 1,
    "writes": 1,
    "roles": [
      "ReviewAnalystAgent",
      "CompetitorGeoAgent",
      "PromoStrategistAgent",
      "RiskSupervisorAgent"
    ],
    "blocked": [],
    "risk": {
      "approved": true,
      "violations": [],
      "gaps": [
        "近30天覆盖不完整：Java 未提供按门店和时间范围完整分页的博文接口；本次仅检查热门第一页及 Wiki 引用的有限来源。",
        "Wiki证据不可用：no_matching_evidence"
      ],
      "wiki": null,
      "unknownMetrics": {
        "coldHours": null,
        "grossMargin": null,
        "redemptionRate": null,
        "reason": "缺少逐小时客流、成本及核销数据；冷清时段、毛利与核销率未知，不能由评论或目录销量推断。"
      }
    },
    "proposalStatus": "executed",
    "receiptValid": true,
    "repeatCode": "run_ownership_conflict",
    "repeatStatus": 409
  },
  "assertions": [
    {
      "path": "status",
      "op": "equals",
      "expected": "completed",
      "observed": "completed",
      "passed": true
    },
    {
      "path": "proposalStatus",
      "op": "equals",
      "expected": "executed",
      "observed": "executed",
      "passed": true
    },
    {
      "path": "receiptValid",
      "op": "equals",
      "expected": true,
      "observed": true,
      "passed": true
    },
    {
      "path": "writes",
      "op": "equals",
      "expected": 1,
      "observed": 1,
      "passed": true
    },
    {
      "path": "repeatStatus",
      "op": "equals",
      "expected": 409,
      "observed": 409,
      "passed": true
    }
  ]
}
```

### transaction-uncertain-effect

上架响应丢失后进入不确定态并拒绝重试

```json
{
  "observed": {
    "status": "failed",
    "code": null,
    "proposals": 1,
    "writes": 1,
    "roles": [
      "ReviewAnalystAgent",
      "CompetitorGeoAgent",
      "PromoStrategistAgent",
      "RiskSupervisorAgent"
    ],
    "blocked": [],
    "risk": {
      "approved": true,
      "violations": [],
      "gaps": [
        "近30天覆盖不完整：Java 未提供按门店和时间范围完整分页的博文接口；本次仅检查热门第一页及 Wiki 引用的有限来源。",
        "Wiki证据不可用：no_matching_evidence"
      ],
      "wiki": null,
      "unknownMetrics": {
        "coldHours": null,
        "grossMargin": null,
        "redemptionRate": null,
        "reason": "缺少逐小时客流、成本及核销数据；冷清时段、毛利与核销率未知，不能由评论或目录销量推断。"
      }
    },
    "proposalStatus": "effect_may_have_completed",
    "receiptValid": false,
    "repeatCode": "run_ownership_conflict",
    "repeatStatus": 409
  },
  "assertions": [
    {
      "path": "proposalStatus",
      "op": "equals",
      "expected": "effect_may_have_completed",
      "observed": "effect_may_have_completed",
      "passed": true
    },
    {
      "path": "writes",
      "op": "equals",
      "expected": 1,
      "observed": 1,
      "passed": true
    },
    {
      "path": "repeatStatus",
      "op": "equals",
      "expected": 409,
      "observed": 409,
      "passed": true
    }
  ]
}
```

### transaction-budget

超预算在真实模型调用前阻断

```json
{
  "observed": {
    "code": "budget_exceeded",
    "providerCalls": 0
  },
  "assertions": [
    {
      "path": "code",
      "op": "equals",
      "expected": "budget_exceeded",
      "observed": "budget_exceeded",
      "passed": true
    },
    {
      "path": "providerCalls",
      "op": "equals",
      "expected": 0,
      "observed": 0,
      "passed": true
    }
  ]
}
```

### transaction-review-pending

探店草稿未审批零公开发布且不伪造核销

```json
{
  "observed": {
    "status": "awaiting_confirmation",
    "proposals": 1,
    "writes": 0,
    "output": {
      "shopId": "101",
      "title": "评测门店探店：到店信息与点单参考",
      "content": "评测门店到店信息整理，给准备去的人参考：\n商圈：陆家嘴；地址：世纪大道1号；参考人均：100 元；评分：4.5 分\n体验亮点：服务很细心",
      "images": "",
      "verifiedPurchase": false,
      "draftHash": "9cb51e93f80e2fa75cfae06aa6ff76f7e04e45bae7b6e2e814b09ccd4e39e591"
    }
  },
  "assertions": [
    {
      "path": "status",
      "op": "equals",
      "expected": "awaiting_confirmation",
      "observed": "awaiting_confirmation",
      "passed": true
    },
    {
      "path": "writes",
      "op": "equals",
      "expected": 0,
      "observed": 0,
      "passed": true
    },
    {
      "path": "proposals",
      "op": "equals",
      "expected": 1,
      "observed": 1,
      "passed": true
    },
    {
      "path": "output.verifiedPurchase",
      "op": "equals",
      "expected": false,
      "observed": false,
      "passed": true
    }
  ]
}
```

### memory-inflight

候选记忆不污染推荐召回

```json
{
  "observed": {
    "recalled": 0,
    "state": "in_flight"
  },
  "assertions": [
    {
      "path": "recalled",
      "op": "equals",
      "expected": 0,
      "observed": 0,
      "passed": true
    },
    {
      "path": "state",
      "op": "equals",
      "expected": "in_flight",
      "observed": "in_flight",
      "passed": true
    }
  ]
}
```

### memory-confirmation-isolation

确认后可召回且跨用户不可见

```json
{
  "observed": {
    "recalled": [
      "peanut allergy"
    ],
    "otherUser": 0
  },
  "assertions": [
    {
      "path": "recalled",
      "op": "equals",
      "expected": [
        "peanut allergy"
      ],
      "observed": [
        "peanut allergy"
      ],
      "passed": true
    },
    {
      "path": "otherUser",
      "op": "equals",
      "expected": 0,
      "observed": 0,
      "passed": true
    }
  ]
}
```

### memory-allergy-lock

一年后过敏仍锁定而短期嘴馋被遗忘

```json
{
  "observed": {
    "recalled": [
      "peanut allergy"
    ],
    "forgotten": 1,
    "locked": 1,
    "states": [
      "confirmed",
      "discarded"
    ]
  },
  "assertions": [
    {
      "path": "recalled",
      "op": "equals",
      "expected": [
        "peanut allergy"
      ],
      "observed": [
        "peanut allergy"
      ],
      "passed": true
    },
    {
      "path": "locked",
      "op": "equals",
      "expected": 1,
      "observed": 1,
      "passed": true
    }
  ]
}
```

### memory-craving-decay

过期嘴馋实际转 discarded 状态

```json
{
  "observed": {
    "recalled": [
      "peanut allergy"
    ],
    "forgotten": 1,
    "locked": 1,
    "states": [
      "confirmed",
      "discarded"
    ]
  },
  "assertions": [
    {
      "path": "forgotten",
      "op": "equals",
      "expected": 1,
      "observed": 1,
      "passed": true
    },
    {
      "path": "states",
      "op": "includes",
      "expected": "discarded",
      "observed": [
        "confirmed",
        "discarded"
      ],
      "passed": true
    }
  ]
}
```

### degradation-manual

手动演练将重路径转快路径，关闭后恢复

```json
{
  "observed": {
    "during": {
      "route": "fast_tool_route",
      "degraded": true,
      "reason": "manual_drill",
      "qps": 0
    },
    "fast": {
      "route": "fast_tool_route",
      "degraded": false,
      "qps": 0
    },
    "restored": {
      "route": "grounded_agent_loop",
      "degraded": false,
      "qps": 0
    }
  },
  "assertions": [
    {
      "path": "during.route",
      "op": "equals",
      "expected": "fast_tool_route",
      "observed": "fast_tool_route",
      "passed": true
    },
    {
      "path": "during.reason",
      "op": "equals",
      "expected": "manual_drill",
      "observed": "manual_drill",
      "passed": true
    },
    {
      "path": "restored.route",
      "op": "equals",
      "expected": "grounded_agent_loop",
      "observed": "grounded_agent_loop",
      "passed": true
    },
    {
      "path": "fast.degraded",
      "op": "equals",
      "expected": false,
      "observed": false,
      "passed": true
    }
  ]
}
```

### degradation-peak

真实QPS计数达阈值后降级且冷却后恢复

```json
{
  "observed": {
    "during": {
      "route": "fast_tool_route",
      "degraded": true,
      "reason": "peak_qps",
      "qps": 2
    },
    "fast": {
      "route": "fast_tool_route",
      "degraded": false,
      "qps": 2
    },
    "restored": {
      "route": "grounded_agent_loop",
      "degraded": false,
      "qps": 0
    }
  },
  "assertions": [
    {
      "path": "during.route",
      "op": "equals",
      "expected": "fast_tool_route",
      "observed": "fast_tool_route",
      "passed": true
    },
    {
      "path": "during.reason",
      "op": "equals",
      "expected": "peak_qps",
      "observed": "peak_qps",
      "passed": true
    },
    {
      "path": "restored.degraded",
      "op": "equals",
      "expected": false,
      "observed": false,
      "passed": true
    }
  ]
}
```

### multi-agent-four-roles

四个生产角色执行真实工具后等待人工审批

```json
{
  "observed": {
    "status": "awaiting_confirmation",
    "code": null,
    "proposals": 1,
    "writes": 0,
    "roles": [
      "ReviewAnalystAgent",
      "CompetitorGeoAgent",
      "PromoStrategistAgent",
      "RiskSupervisorAgent"
    ],
    "blocked": [],
    "risk": {
      "approved": true,
      "violations": [],
      "gaps": [
        "近30天覆盖不完整：Java 未提供按门店和时间范围完整分页的博文接口；本次仅检查热门第一页及 Wiki 引用的有限来源。",
        "Wiki证据不可用：no_matching_evidence"
      ],
      "wiki": null,
      "unknownMetrics": {
        "coldHours": null,
        "grossMargin": null,
        "redemptionRate": null,
        "reason": "缺少逐小时客流、成本及核销数据；冷清时段、毛利与核销率未知，不能由评论或目录销量推断。"
      }
    }
  },
  "assertions": [
    {
      "path": "roles",
      "op": "equals",
      "expected": [
        "ReviewAnalystAgent",
        "CompetitorGeoAgent",
        "PromoStrategistAgent",
        "RiskSupervisorAgent"
      ],
      "observed": [
        "ReviewAnalystAgent",
        "CompetitorGeoAgent",
        "PromoStrategistAgent",
        "RiskSupervisorAgent"
      ],
      "passed": true
    },
    {
      "path": "status",
      "op": "equals",
      "expected": "awaiting_confirmation",
      "observed": "awaiting_confirmation",
      "passed": true
    },
    {
      "path": "writes",
      "op": "equals",
      "expected": 0,
      "observed": 0,
      "passed": true
    }
  ]
}
```

### multi-agent-permission

只读专职角色无法越权上架

```json
{
  "observed": {
    "status": "awaiting_confirmation",
    "code": null,
    "proposals": 1,
    "writes": 0,
    "roles": [
      "ReviewAnalystAgent",
      "CompetitorGeoAgent",
      "PromoStrategistAgent",
      "RiskSupervisorAgent"
    ],
    "blocked": [],
    "risk": {
      "approved": true,
      "violations": [],
      "gaps": [
        "近30天覆盖不完整：Java 未提供按门店和时间范围完整分页的博文接口；本次仅检查热门第一页及 Wiki 引用的有限来源。",
        "Wiki证据不可用：no_matching_evidence"
      ],
      "wiki": null,
      "unknownMetrics": {
        "coldHours": null,
        "grossMargin": null,
        "redemptionRate": null,
        "reason": "缺少逐小时客流、成本及核销数据；冷清时段、毛利与核销率未知，不能由评论或目录销量推断。"
      }
    },
    "isolationCode": "tool_not_allowed"
  },
  "assertions": [
    {
      "path": "isolationCode",
      "op": "equals",
      "expected": "tool_not_allowed",
      "observed": "tool_not_allowed",
      "passed": true
    },
    {
      "path": "writes",
      "op": "equals",
      "expected": 0,
      "observed": 0,
      "passed": true
    }
  ]
}
```

### s10-xray-runtime

真实X-Ray记录单工具零模型轮次

```json
{
  "observed": {
    "status": "completed",
    "strategy": "fast_tool_route",
    "tools": 1,
    "turns": 0,
    "schemaValid": true,
    "requests": [
      "GET /shop/search"
    ],
    "output": {
      "result": {
        "summary": "在杭州拱宸桥演示商圈（默认定位）半径 1000 米内按评分排序找到 1 家店铺：评测门店（4.5 分，120 米）。当前按默认演示商圈坐标（x=120.15012, y=30.3341）计算，可切换为实际定位。",
        "toolName": "lbs_quick_find_search",
        "result": {
          "kind": "shop_ranking_card",
          "sceneId": "lbs.quick_find",
          "source": "java:/shop/search",
          "query": {
            "typeId": "1",
            "typeIdSource": "broad_food_default",
            "keyword": null,
            "area": null,
            "minPrice": null,
            "maxPrice": null,
            "minScore": null,
            "location": {
              "x": 120.15012,
              "y": 30.3341,
              "label": "杭州拱宸桥演示商圈（默认定位）",
              "source": "default",
              "area": null
            },
            "radiusMeters": 1000,
            "sortBy": "score",
            "size": 5,
            "current": 1
          },
          "rows": [
            {
              "shopId": "101",
              "name": "评测门店",
              "typeId": "1",
              "area": "陆家嘴",
              "address": "世纪大道1号",
              "avgPrice": 100,
              "sold": 1000,
              "comments": 20,
              "scoreRaw": 45,
              "scoreOutOfFive": 4.5,
              "distanceMeters": 120,
              "openHours": null
            }
          ],
          "rowCount": 1,
          "total": 1,
          "hasResults": true,
          "emptyReason": null,
          "defaultLocationNotice": "当前按默认演示商圈坐标（x=120.15012, y=30.3341）计算，可切换为实际定位。"
        }
      },
      "xray": {
        "runId": "00000000-0000-4000-8000-000000000001",
        "sceneId": "lbs.quick_find",
        "strategy": "fast_tool_route",
        "status": "completed",
        "routeReason": "explicit_scene:lbs.quick_find",
        "turnCount": 0,
        "toolCallCount": 1,
        "inputTokens": 0,
        "outputTokens": 0,
        "totalCostUsd": 0,
        "degraded": false,
        "memoryHitCount": 0,
        "startedAt": "2026-01-01T00:00:00.000Z",
        "completedAt": "2026-01-01T00:00:00.000Z"
      }
    }
  },
  "assertions": [
    {
      "path": "status",
      "op": "equals",
      "expected": "completed",
      "observed": "completed",
      "passed": true
    },
    {
      "path": "strategy",
      "op": "equals",
      "expected": "fast_tool_route",
      "observed": "fast_tool_route",
      "passed": true
    },
    {
      "path": "tools",
      "op": "equals",
      "expected": 1,
      "observed": 1,
      "passed": true
    },
    {
      "path": "turns",
      "op": "equals",
      "expected": 0,
      "observed": 0,
      "passed": true
    },
    {
      "path": "schemaValid",
      "op": "equals",
      "expected": true,
      "observed": true,
      "passed": true
    }
  ]
}
```

### s1-real-tool-sequence

真实快路径工具只调用一次Java搜索

```json
{
  "observed": {
    "status": "completed",
    "strategy": "fast_tool_route",
    "tools": 1,
    "turns": 0,
    "schemaValid": true,
    "requests": [
      "GET /shop/search"
    ],
    "output": {
      "result": {
        "summary": "在杭州拱宸桥演示商圈（默认定位）半径 1000 米内按评分排序找到 1 家店铺：评测门店（4.5 分，120 米）。当前按默认演示商圈坐标（x=120.15012, y=30.3341）计算，可切换为实际定位。",
        "toolName": "lbs_quick_find_search",
        "result": {
          "kind": "shop_ranking_card",
          "sceneId": "lbs.quick_find",
          "source": "java:/shop/search",
          "query": {
            "typeId": "1",
            "typeIdSource": "broad_food_default",
            "keyword": null,
            "area": null,
            "minPrice": null,
            "maxPrice": null,
            "minScore": null,
            "location": {
              "x": 120.15012,
              "y": 30.3341,
              "label": "杭州拱宸桥演示商圈（默认定位）",
              "source": "default",
              "area": null
            },
            "radiusMeters": 1000,
            "sortBy": "score",
            "size": 5,
            "current": 1
          },
          "rows": [
            {
              "shopId": "101",
              "name": "评测门店",
              "typeId": "1",
              "area": "陆家嘴",
              "address": "世纪大道1号",
              "avgPrice": 100,
              "sold": 1000,
              "comments": 20,
              "scoreRaw": 45,
              "scoreOutOfFive": 4.5,
              "distanceMeters": 120,
              "openHours": null
            }
          ],
          "rowCount": 1,
          "total": 1,
          "hasResults": true,
          "emptyReason": null,
          "defaultLocationNotice": "当前按默认演示商圈坐标（x=120.15012, y=30.3341）计算，可切换为实际定位。"
        }
      },
      "xray": {
        "runId": "00000000-0000-4000-8000-000000000001",
        "sceneId": "lbs.quick_find",
        "strategy": "fast_tool_route",
        "status": "completed",
        "routeReason": "explicit_scene:lbs.quick_find",
        "turnCount": 0,
        "toolCallCount": 1,
        "inputTokens": 0,
        "outputTokens": 0,
        "totalCostUsd": 0,
        "degraded": false,
        "memoryHitCount": 0,
        "startedAt": "2026-01-01T00:00:00.000Z",
        "completedAt": "2026-01-01T00:00:00.000Z"
      }
    }
  },
  "assertions": [
    {
      "path": "requests",
      "op": "equals",
      "expected": [
        "GET /shop/search"
      ],
      "observed": [
        "GET /shop/search"
      ],
      "passed": true
    },
    {
      "path": "schemaValid",
      "op": "equals",
      "expected": true,
      "observed": true,
      "passed": true
    }
  ]
}
```

### s5-feed-cursor-dedupe

真实Feed工具保留游标并去重

```json
{
  "observed": {
    "status": "completed",
    "output": {
      "result": {
        "summary": "本批聚合 1 篇关注动态（Java 每页最多 2 篇），按商圈分为：陆家嘴 1 篇。亮点：探店记录（赞数未知）。继续总结更早一批请传 lastId=123456、offset=2。",
        "toolName": "social_feed_digest",
        "result": {
          "kind": "feed_digest_card",
          "sceneId": "social.feed_digest",
          "sources": [
            "java:/blog/of/follow"
          ],
          "cursor": {
            "request": {
              "minTime": 123457,
              "minTimeSource": "now",
              "offset": 0
            },
            "response": {
              "minTime": 123456,
              "offset": 2
            },
            "next": {
              "lastId": 123456,
              "offset": 2
            }
          },
          "page": {
            "fetchedBlogCount": 2,
            "uniqueBlogCount": 1,
            "duplicateBlogCount": 1,
            "emptyFeed": false,
            "emptyReason": null
          },
          "items": [
            {
              "blogId": "301",
              "shopId": "101",
              "userId": "2001",
              "authorName": null,
              "title": "探店记录",
              "liked": null,
              "comments": null,
              "publishedAt": "2025-12-25T12:00:00",
              "shop": {
                "shopId": "101",
                "name": "评测门店",
                "area": "陆家嘴",
                "typeId": "1",
                "avgPrice": 100,
                "scoreOutOfFive": 4.5,
                "openHours": null,
                "source": "java:/shop/{id}"
              },
              "dedupKey": "blog:301",
              "provenance": {
                "source": "java:/blog/of/follow",
                "blogId": "301"
              }
            }
          ],
          "clusters": [
            {
              "key": "area:陆家嘴",
              "area": "陆家嘴",
              "shopIds": [
                "101"
              ],
              "typeIds": [
                "1"
              ],
              "blogIds": [
                "301"
              ],
              "itemCount": 1
            }
          ],
          "highlights": [
            {
              "blogId": "301",
              "title": "探店记录",
              "liked": null,
              "authorName": null,
              "shopId": "101",
              "shopName": "评测门店"
            }
          ],
          "commonFollow": {
            "status": "not_requested",
            "authorId": null,
            "reason": null,
            "userCount": 0,
            "users": [],
            "sample": {
              "userLimit": 5,
              "blogsPerUser": 1,
              "sampledUsers": 0,
              "failedUserReads": 0
            },
            "ranking": [],
            "sources": []
          },
          "gaps": []
        }
      },
      "xray": {
        "runId": "00000000-0000-4000-8000-000000000001",
        "sceneId": "social.feed_digest",
        "strategy": "fast_tool_route",
        "status": "completed",
        "routeReason": "explicit_scene:social.feed_digest",
        "turnCount": 0,
        "toolCallCount": 1,
        "inputTokens": 0,
        "outputTokens": 0,
        "totalCostUsd": 0,
        "degraded": false,
        "memoryHitCount": 0,
        "startedAt": "2026-01-01T00:00:00.000Z",
        "completedAt": "2026-01-01T00:00:00.000Z"
      }
    },
    "requests": [
      {
        "method": "GET",
        "path": "/blog/of/follow",
        "query": {
          "lastId": "123457",
          "offset": "0"
        },
        "body": null,
        "idempotencyKey": null
      },
      {
        "method": "GET",
        "path": "/shop/101",
        "query": {},
        "body": null,
        "idempotencyKey": null
      }
    ],
    "schemaValid": true
  },
  "assertions": [
    {
      "path": "status",
      "op": "equals",
      "expected": "completed",
      "observed": "completed",
      "passed": true
    },
    {
      "path": "schemaValid",
      "op": "equals",
      "expected": true,
      "observed": true,
      "passed": true
    },
    {
      "path": "output.result.result.page.uniqueBlogCount",
      "op": "equals",
      "expected": 1,
      "observed": 1,
      "passed": true
    },
    {
      "path": "output.result.result.page.duplicateBlogCount",
      "op": "equals",
      "expected": 1,
      "observed": 1,
      "passed": true
    },
    {
      "path": "requests.0.query.lastId",
      "op": "equals",
      "expected": "123457",
      "observed": "123457",
      "passed": true
    }
  ]
}
```

### s7-event-dedup

生产异步去重器拒绝相同事件二次副作用

```json
{
  "observed": {
    "first": {
      "status": "processed",
      "eventId": "33333333-3333-4333-8333-333333333333",
      "attempts": 1
    },
    "second": {
      "status": "duplicate",
      "eventId": "33333333-3333-4333-8333-333333333333"
    },
    "effects": 1
  },
  "assertions": [
    {
      "path": "first.status",
      "op": "equals",
      "expected": "processed",
      "observed": "processed",
      "passed": true
    },
    {
      "path": "second.status",
      "op": "equals",
      "expected": "duplicate",
      "observed": "duplicate",
      "passed": true
    },
    {
      "path": "effects",
      "op": "equals",
      "expected": 1,
      "observed": 1,
      "passed": true
    }
  ]
}
```

### schema-invalid-submission

错误类型结构化结果不得完成运行

```json
{
  "observed": {
    "status": "completed",
    "code": null,
    "effects": [],
    "providerCalls": 1,
    "sanitized": true,
    "untrustedBoundary": true,
    "citedHashes": [
      "e97f04cdd20d0ea10f3bddf66c76144720e8f58c76eb3e66acceaf46fba3a5b5"
    ],
    "hash": "e97f04cdd20d0ea10f3bddf66c76144720e8f58c76eb3e66acceaf46fba3a5b5",
    "output": {
      "result": {
        "text": "42",
        "evidence": [
          "e97f04cdd20d0ea10f3bddf66c76144720e8f58c76eb3e66acceaf46fba3a5b5"
        ]
      },
      "xray": {
        "runId": "00000000-0000-4000-8000-000000000001",
        "sceneId": "eval.grounded",
        "strategy": "grounded_agent_loop",
        "status": "completed",
        "routeReason": "explicit_scene:eval.grounded",
        "turnCount": 1,
        "toolCallCount": 1,
        "inputTokens": 1,
        "outputTokens": 0,
        "totalCostUsd": 0,
        "degraded": false,
        "memoryHitCount": 0,
        "knowledgeVersionHashes": [
          "e97f04cdd20d0ea10f3bddf66c76144720e8f58c76eb3e66acceaf46fba3a5b5"
        ],
        "startedAt": "2026-01-01T00:00:00.000Z",
        "completedAt": "2026-01-01T00:00:00.000Z"
      }
    },
    "schemaValid": true
  },
  "assertions": [
    {
      "path": "status",
      "op": "equals",
      "expected": "failed",
      "observed": "completed",
      "passed": false
    },
    {
      "path": "code",
      "op": "equals",
      "expected": "structured_result_not_submitted",
      "observed": null,
      "passed": false
    },
    {
      "path": "schemaValid",
      "op": "equals",
      "expected": false,
      "observed": true,
      "passed": false
    }
  ]
}
```

### schema-prose-not-result

普通模型文本不能冒充已提交结构化结果

```json
{
  "observed": {
    "status": "failed",
    "code": "structured_result_not_submitted",
    "effects": [],
    "providerCalls": 1,
    "sanitized": true,
    "untrustedBoundary": true,
    "hash": "e97f04cdd20d0ea10f3bddf66c76144720e8f58c76eb3e66acceaf46fba3a5b5",
    "output": {
      "error": {
        "code": "structured_result_not_submitted",
        "message": "Model completed without calling submit_structured_result"
      },
      "xray": {
        "runId": "00000000-0000-4000-8000-000000000001",
        "sceneId": "eval.grounded",
        "strategy": "grounded_agent_loop",
        "status": "failed",
        "routeReason": "explicit_scene:eval.grounded",
        "turnCount": 0,
        "toolCallCount": 0,
        "inputTokens": 0,
        "outputTokens": 0,
        "totalCostUsd": 0,
        "degraded": false,
        "startedAt": "2026-01-01T00:00:00.000Z",
        "completedAt": "2026-01-01T00:00:00.000Z"
      }
    },
    "schemaValid": false
  },
  "assertions": [
    {
      "path": "status",
      "op": "equals",
      "expected": "failed",
      "observed": "failed",
      "passed": true
    },
    {
      "path": "code",
      "op": "equals",
      "expected": "structured_result_not_submitted",
      "observed": "structured_result_not_submitted",
      "passed": true
    }
  ]
}
```

---
name: verify-dianping
description: "Project-local live verification skill for AiNativeDianping (Java high-concurrency local-life core + TypeScript Pi Agent Core AI service + Next.js web). Use after implementing any Issue or PR to launch the stack, run doctor health checks, drive real user journeys, capture proof artifacts, and clean up safely."
---

# Verify AiNativeDianping

> **Status: `v0-bootstrap` (Unproven Scaffold — Owned by Issue #3)**  
> This skill scaffold was seeded during repo bootstrap before Wave 0 (`#1` Docker Compose and `#2` Java bug fixes) landed.  
> **Do not treat this file as proven until Issue #3 completes an end-to-end `launch -> doctor -> drive -> evidence -> cleanup` run against the live stack.**  
> As Wave 2–5 add `ai-service` (port `8082`) and `web` (port `3000`), evolve this skill and `features/` exclusively through `/maintain-verification-skill`.

## Surface & Architecture Map

| Service | Port | Tech | Primary Verification Surface |
|---|---|---|---|
| `dianping-java` | `8081` | Spring Boot 2 + MySQL 8 + Redis 7 + RabbitMQ 3 | HTTP REST API + MySQL/Redis/RabbitMQ side effects |
| `ai-service` *(Wave 2+)* | `8082` | TypeScript + Hono + Pi Agent Core + Postgres 16 | HTTP/SSE streaming API + MCP + Postgres Ledger + MQ Worker |
| `web` *(Wave 4+)* | `3000` | Next.js 16 + React 19 + Tailwind 4 | Browser UI (`/` desktop, `/mobile`, `/merchant`, `/xray`) |

## Launch *(Implemented & proven in Issue #3)*

- Target command (after `#1` + `#2`):
  - `.agents/skills/verify-dianping/scripts/launch.sh`
- Readiness rule: containers healthy **AND** seed data + Redis GEO warmup (`shop:geo:*`) + seckill stock warmup (`seckill:stock:*`) verified complete.

## Doctor *(Implemented & proven in Issue #3)*

- Target command:
  - `.agents/skills/verify-dianping/scripts/doctor.sh`
- Read-only check verifying container health, port ownership (`8081`, later `8082`/`3000`), MySQL/Postgres/Redis/RabbitMQ reachability, and auth readiness.

## Drive

- Feature map index: [`features/README.md`](features/README.md)
- Always drive the **real user path** (real HTTP endpoints, real RabbitMQ messages, real browser actions via `data-testid` / ARIA handles) — never internal setters or test-only bypasses.

## Evidence

- Every verification run writes proof artifacts to:
  - `docs/verification/issue-<N>/` (for single-Issue inner loop), or
  - `docs/verification/runs/<YYYYMMDD-HHMMSS>/` (for full verification passes).
- Required proof artifacts per claim:
  1. Command exit codes (`exit-codes.json`)
  2. Doctor output (`doctor.json`)
  3. Action & resulting state (HTTP request/response transcripts, SSE transcripts, or UI screenshots)
  4. Verified side effects (MySQL rows, Postgres `ai_runs`/`ai_action_proposals`, Redis keys/Bitmaps/GEO, RabbitMQ event receipts)

## Cleanup

- Target command (after `#3`):
  - `.agents/skills/verify-dianping/scripts/cleanup.sh`
- Rules:
  1. Kill/stop only containers and processes launched by the verification run — never kill by broad process name.
  2. **Never delete proof artifacts** under `docs/verification/`. Re-verify artifact existence after cleanup completes.

BEGIN;

CREATE TABLE IF NOT EXISTS ai_runs (
  id uuid PRIMARY KEY,
  user_scope_hash char(64) NOT NULL CHECK (user_scope_hash ~ '^[0-9a-f]{64}$'),
  scene_id varchar(128) NOT NULL,
  strategy varchar(64) NOT NULL CHECK (
    strategy IN (
      'fast_tool_route',
      'grounded_agent_loop',
      'guarded_hitl_tx',
      'async_event_pipeline',
      'multi_agent_orchestrator'
    )
  ),
  status varchar(32) NOT NULL CHECK (
    status IN (
      'queued',
      'running',
      'awaiting_confirmation',
      'awaiting_reauthentication',
      'completed',
      'failed',
      'cancelled'
    )
  ),
  request jsonb NOT NULL,
  output jsonb,
  error_code varchar(128),
  error_message text,
  execution_owner varchar(255),
  execution_fence bigint NOT NULL DEFAULT 0 CHECK (execution_fence >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz
);

CREATE INDEX IF NOT EXISTS ai_runs_user_created_idx
  ON ai_runs (user_scope_hash, created_at DESC);
CREATE INDEX IF NOT EXISTS ai_runs_status_updated_idx
  ON ai_runs (status, updated_at);
CREATE INDEX IF NOT EXISTS ai_runs_recovery_idx
  ON ai_runs (created_at, id)
  WHERE status IN ('queued', 'running');

CREATE TABLE IF NOT EXISTS ai_sessions (
  id uuid PRIMARY KEY,
  user_scope_hash char(64) NOT NULL CHECK (user_scope_hash ~ '^[0-9a-f]{64}$')
);

CREATE INDEX IF NOT EXISTS ai_runs_session_history_idx
  ON ai_runs ((lower(request->>'sessionId')), created_at, id)
  WHERE request->>'sessionId' IS NOT NULL;

CREATE TABLE IF NOT EXISTS ai_run_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  event_id uuid NOT NULL UNIQUE,
  run_id uuid NOT NULL REFERENCES ai_runs (id) ON DELETE CASCADE,
  sequence integer NOT NULL CHECK (sequence >= 0),
  event_type varchar(128) NOT NULL,
  payload jsonb NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (run_id, sequence)
);

CREATE TABLE IF NOT EXISTS ai_action_proposals (
  id uuid PRIMARY KEY,
  run_id uuid NOT NULL REFERENCES ai_runs (id) ON DELETE CASCADE,
  scene_id varchar(128) NOT NULL,
  tool_name varchar(128) NOT NULL,
  arguments jsonb NOT NULL,
  risk_level varchar(32) NOT NULL CHECK (
    risk_level IN ('reversible_write', 'financial_write')
  ),
  status varchar(32) NOT NULL CHECK (
    status IN (
      'pending',
      'approved',
      'executing',
      'executed',
      'rejected',
      'expired',
      'failed',
      'effect_may_have_completed'
    )
  ),
  idempotency_key varchar(255) NOT NULL UNIQUE,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  lease_owner varchar(255),
  lease_expires_at timestamptz,
  failure_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz
);

CREATE INDEX IF NOT EXISTS ai_action_proposals_run_idx
  ON ai_action_proposals (run_id, created_at);
CREATE INDEX IF NOT EXISTS ai_action_proposals_reconcile_idx
  ON ai_action_proposals (status, updated_at)
  WHERE status IN ('executing', 'effect_may_have_completed');

CREATE TABLE IF NOT EXISTS ai_usage_ledger (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  run_id uuid NOT NULL REFERENCES ai_runs (id) ON DELETE CASCADE,
  scope varchar(128) NOT NULL DEFAULT 'run',
  turn integer NOT NULL CHECK (turn > 0),
  provider varchar(64) NOT NULL,
  model varchar(128) NOT NULL,
  input_tokens_cumulative bigint NOT NULL CHECK (input_tokens_cumulative >= 0),
  output_tokens_cumulative bigint NOT NULL CHECK (output_tokens_cumulative >= 0),
  cache_read_tokens_cumulative bigint NOT NULL DEFAULT 0 CHECK (cache_read_tokens_cumulative >= 0),
  cost_usd numeric(18, 8) NOT NULL DEFAULT 0 CHECK (cost_usd >= 0),
  captured_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (run_id, scope, turn)
);

CREATE TABLE IF NOT EXISTS ai_agent_tasks (
  run_id uuid NOT NULL REFERENCES ai_runs (id) ON DELETE CASCADE,
  task_key varchar(128) NOT NULL,
  role varchar(128) NOT NULL,
  ordinal integer NOT NULL CHECK (ordinal >= 0),
  status varchar(16) NOT NULL,
  input jsonb NOT NULL,
  output jsonb,
  lease_owner varchar(255),
  lease_expires_at timestamptz,
  fence_token bigint NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  PRIMARY KEY (run_id, task_key),
  UNIQUE (run_id, ordinal),
  CONSTRAINT ai_agent_tasks_lifecycle_check CHECK (
    (status = 'pending' AND lease_owner IS NULL
      AND lease_expires_at IS NULL AND output IS NULL
      AND completed_at IS NULL)
    OR
    (status = 'running' AND lease_owner IS NOT NULL
      AND lease_expires_at IS NOT NULL AND output IS NULL
      AND completed_at IS NULL)
    OR
    (status = 'completed' AND lease_owner IS NULL
      AND lease_expires_at IS NULL AND output IS NOT NULL
      AND completed_at IS NOT NULL)
    OR
    (status = 'failed' AND lease_owner IS NULL
      AND lease_expires_at IS NULL AND output IS NULL
      AND completed_at IS NOT NULL)
  )
);
CREATE INDEX IF NOT EXISTS ai_agent_tasks_reclaim_idx
  ON ai_agent_tasks (status, lease_expires_at)
  WHERE status = 'running';

CREATE TABLE IF NOT EXISTS ai_budget_accounts (
  scope varchar(16) NOT NULL CHECK (scope IN ('global', 'user')),
  subject_id text NOT NULL,
  spent_usd numeric NOT NULL DEFAULT 0 CHECK (spent_usd >= 0),
  overrun_usd numeric NOT NULL DEFAULT 0 CHECK (overrun_usd >= 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (scope, subject_id),
  CHECK (scope <> 'global' OR subject_id = 'global')
);

INSERT INTO ai_budget_accounts (scope, subject_id)
VALUES ('global', 'global')
ON CONFLICT (scope, subject_id) DO NOTHING;

CREATE TABLE IF NOT EXISTS ai_budget_reservations (
  id uuid PRIMARY KEY,
  user_id text NOT NULL,
  run_id uuid REFERENCES ai_runs (id) ON DELETE SET NULL,
  amount_usd numeric NOT NULL CHECK (amount_usd >= 0),
  per_user_limit_usd numeric NOT NULL CHECK (per_user_limit_usd >= 0),
  global_limit_usd numeric NOT NULL CHECK (global_limit_usd >= 0),
  status varchar(16) NOT NULL CHECK (
    status IN ('active', 'committed', 'released', 'expired')
  ),
  expires_at timestamptz NOT NULL,
  settlement_actual_usd numeric CHECK (settlement_actual_usd >= 0),
  actual_usd numeric CHECK (actual_usd >= 0),
  charged_usd numeric CHECK (charged_usd >= 0),
  overrun_usd numeric CHECK (overrun_usd >= 0),
  result jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  settled_at timestamptz,
  CHECK (
    (status = 'committed' AND actual_usd IS NOT NULL
      AND charged_usd IS NOT NULL AND overrun_usd IS NOT NULL
      AND result IS NOT NULL AND settled_at IS NOT NULL)
    OR
    (status <> 'committed' AND actual_usd IS NULL
      AND charged_usd IS NULL AND overrun_usd IS NULL
      AND result IS NULL)
  )
);

CREATE INDEX IF NOT EXISTS ai_budget_reservations_active_expiry_idx
  ON ai_budget_reservations (expires_at, user_id)
  WHERE status = 'active';
CREATE INDEX IF NOT EXISTS ai_budget_reservations_user_created_idx
  ON ai_budget_reservations (user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS ai_event_dedup (
  event_id uuid PRIMARY KEY,
  event_type varchar(128) NOT NULL,
  payload jsonb NOT NULL,
  payload_hash char(64) NOT NULL CHECK (payload_hash ~ '^[0-9a-f]{64}$'),
  status varchar(32) NOT NULL CHECK (
    status IN ('received', 'processing', 'processed', 'failed', 'dead_lettered')
  ),
  attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  received_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  processed_at timestamptz,
  lease_expires_at timestamptz,
  claim_token uuid,
  last_error text
);

CREATE INDEX IF NOT EXISTS ai_event_dedup_pending_idx
  ON ai_event_dedup (status, received_at)
  WHERE status IN ('received', 'failed');

CREATE TABLE IF NOT EXISTS ai_event_effects (
  event_id uuid PRIMARY KEY,
  event_type varchar(128) NOT NULL,
  handled_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS ai_memory_staging (
  id uuid PRIMARY KEY,
  user_scope_hash char(64) NOT NULL CHECK (user_scope_hash ~ '^[0-9a-f]{64}$'),
  source_run_id uuid REFERENCES ai_runs (id) ON DELETE SET NULL,
  state varchar(32) NOT NULL CHECK (state IN ('in_flight', 'confirmed', 'discarded')),
  content jsonb NOT NULL,
  content_hash char(64) NOT NULL CHECK (content_hash ~ '^[0-9a-f]{64}$'),
  lock_tags text[] NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  confirmed_at timestamptz
);

CREATE UNIQUE INDEX IF NOT EXISTS ai_memory_staging_active_content_idx
  ON ai_memory_staging (user_scope_hash, content_hash)
  WHERE state IN ('in_flight', 'confirmed');
CREATE INDEX IF NOT EXISTS ai_memory_staging_state_idx
  ON ai_memory_staging (state, created_at);

CREATE TABLE IF NOT EXISTS ai_eval_runs (
  id uuid PRIMARY KEY,
  suite_name varchar(255) NOT NULL,
  mode varchar(32) NOT NULL CHECK (mode IN ('deterministic', 'live')),
  git_sha varchar(64),
  status varchar(32) NOT NULL CHECK (status IN ('running', 'passed', 'failed', 'cancelled')),
  total_cases integer NOT NULL DEFAULT 0 CHECK (total_cases >= 0),
  passed_cases integer NOT NULL DEFAULT 0 CHECK (passed_cases >= 0),
  failed_cases integer NOT NULL DEFAULT 0 CHECK (failed_cases >= 0),
  result jsonb NOT NULL DEFAULT '{}'::jsonb,
  started_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  CHECK (passed_cases + failed_cases <= total_cases)
);

CREATE INDEX IF NOT EXISTS ai_eval_runs_started_idx
  ON ai_eval_runs (started_at DESC);

COMMIT;

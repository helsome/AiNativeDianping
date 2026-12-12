import type { AiRunRequest, ExecutionStrategy } from '@dianping/contracts';
import { executionStrategySchema, sceneIdSchema } from '@dianping/contracts';
import { z } from 'zod';

import type { ModelTier } from '../gateway/types.js';
import type { ActionProposalRecord, RiskLevel } from '../ledger/types.js';
import type { ToolResult } from '../tools/types.js';
import type { Permission } from '../policy/types.js';
import type { SessionTurnSummary } from './session-context.js';

export const sceneDomainSchema = z.enum([
  'lbs',
  'dining',
  'seckill',
  'growth',
  'social',
  'ugc',
  'merchant_ops',
  'support',
]);

export const modelTierSchema = z.enum([
  'fast',
  'balanced',
  'reasoning',
  'deterministic',
]);

export const scenePolicySchema = z
  .object({
    requireHitlFor: z.array(z.enum(['reversible_write', 'financial_write'])),
    maxTurns: z.number().int().positive().max(64),
    maxToolCalls: z.number().int().nonnegative().max(256),
    maxTokens: z.number().int().positive(),
    timeoutMs: z.number().int().positive(),
  })
  .strict();

export const sceneMemorySchema = z
  .object({
    recallTopK: z.number().int().nonnegative().max(50),
    writeMode: z.enum(['none', 'inline_interval', 'event_trigger']),
    lockTags: z.array(z.string().min(1).max(64)).optional(),
    decayDays: z.number().int().positive().optional(),
  })
  .strict();

export const sceneKnowledgeSchema = z
  .object({
    enabled: z.boolean(),
    requireVersionHash: z.boolean(),
    onMissingEvidence: z.enum(['honest_gap', 'fallback_read']),
  })
  .strict();

export const sceneDegradationSchema = z
  .object({
    triggerOnPeakQps: z.boolean(),
    fallbackStrategy: z.enum(['fast_tool_route', 'java_cache_direct']),
  })
  .strict();

export const sceneRoutingSchema = z
  .object({
    keywords: z.array(z.string().min(1).max(64)),
    estimatedCostUsd: z.number().nonnegative(),
    priority: z.number().int().optional(),
  })
  .strict();

export const sceneManifestCoreSchema = z
  .object({
    sceneId: sceneIdSchema,
    title: z.string().min(1).max(128),
    domain: sceneDomainSchema,
    strategy: executionStrategySchema,
    modelTier: modelTierSchema,
    allowedTools: z.array(z.string().min(1).max(128)),
    policy: scenePolicySchema,
    memory: sceneMemorySchema,
    knowledge: sceneKnowledgeSchema,
    degradation: sceneDegradationSchema,
    routing: sceneRoutingSchema,
  })
  .strict();

export interface FastPathPlan {
  toolName: string;
  buildArguments(
    input: string,
    request: AiRunRequest,
    execution?: { degraded: boolean },
  ): Record<string, unknown>;
  summarize(result: unknown): string;
}

export interface HitlPrecheckStep {
  toolName: string;
  buildArguments(
    input: string,
    request: AiRunRequest,
    upstreamOutput?: unknown,
  ): Record<string, unknown>;
}

export interface HitlProposalPlan {
  precheck: readonly HitlPrecheckStep[];
  toolName: string;
  riskLevel: RiskLevel;
  buildArguments(
    input: string,
    request: AiRunRequest,
    precheckResults: readonly ToolResult[],
    upstreamOutput: unknown,
    idempotencyKey: string,
  ): Record<string, unknown>;
  idempotencyKey(
    input: string,
    request: AiRunRequest,
    precheckResults: readonly ToolResult[],
    findProposal: (key: string) => Promise<ActionProposalRecord | undefined>,
  ): string | Promise<string>;
  expiresInMs?: number;
  summarize(result: unknown): string;
}

export interface KnowledgeFallbackPlan {
  toolName: string;
  buildArguments(
    input: string,
    request: AiRunRequest,
    gapReason: string,
  ): Record<string, unknown>;
}

export interface AgentRolePlan {
  role: string;
  systemPrompt: string;
  allowedTools: readonly string[];
  modelTier?: ModelTier;
  maxTurns?: number;
  timeoutMs?: number;
  grantedPermissions?: readonly Permission[];
  outputSchema?: z.ZodType;
  autoSubmitTool?: string;
  /** Project a compact model call into the full, policy-checked business tool. */
  toolBinding?: {
    parameters: z.ZodObject;
    bind(
      args: Record<string, unknown>,
      request: AiRunRequest,
      findings: readonly AgentRoleFinding[],
      runCreatedAt: string,
    ): Record<string, unknown>;
  };
  buildInput?(
    input: string,
    request: AiRunRequest,
    findings: readonly AgentRoleFinding[],
    runCreatedAt: string,
  ): string;
}

export interface AgentRoleFinding {
  role: string;
  text: string;
  result?: unknown;
}

export interface MultiAgentPlan {
  agents: readonly AgentRolePlan[];
  supervisor: AgentRolePlan;
  buildOutput?(
    findings: readonly AgentRoleFinding[],
    supervisor: AgentRoleFinding,
  ): unknown;
}

export interface AsyncScenePlan {
  eventTypes: readonly string[];
}

export interface SceneManifest<TOutput = unknown> {
  sceneId: string;
  title: string;
  domain: z.output<typeof sceneDomainSchema>;
  strategy: ExecutionStrategy;
  modelTier: ModelTier;
  allowedTools: readonly string[];
  policy: z.output<typeof scenePolicySchema>;
  memory: z.output<typeof sceneMemorySchema>;
  knowledge: z.output<typeof sceneKnowledgeSchema>;
  degradation: z.output<typeof sceneDegradationSchema>;
  routing: z.output<typeof sceneRoutingSchema>;
  outputSchema: z.ZodType<TOutput>;
  systemPrompt: string;
  /** Reject an incompatible keyword match, or provide a label for a structural match. */
  matchIntent?(request: AiRunRequest): string | false | undefined;
  summarizeSessionTurn?(output: unknown): SessionTurnSummary | undefined;
  groundedOutputTool?: string;
  /** Take the validated tool result directly, without a model transcription. */
  autoSubmitTool?: string;
  authorizeStart?(request: AiRunRequest): void | Promise<void>;
  fastPath?: FastPathPlan;
  hitl?: HitlProposalPlan;
  knowledgeFallback?: KnowledgeFallbackPlan;
  async?: AsyncScenePlan;
  multiAgent?: MultiAgentPlan;
}

export interface SceneManifestSummary {
  sceneId: string;
  title: string;
  domain: string;
  strategy: ExecutionStrategy;
  modelTier: ModelTier;
  allowedTools: readonly string[];
  policy: SceneManifest['policy'];
  memory: SceneManifest['memory'];
  knowledge: SceneManifest['knowledge'];
  degradation: SceneManifest['degradation'];
  routing: SceneManifest['routing'];
  hasFastPath: boolean;
  hasHitl: boolean;
  hasAsync: boolean;
  hasMultiAgent: boolean;
}

export class SceneManifestError extends Error {
  readonly code = 'scene_manifest_invalid';
  readonly status = 500;
  readonly sceneId: string | undefined;

  constructor(message: string, sceneId?: string) {
    super(message);
    this.name = 'SceneManifestError';
    this.sceneId = sceneId;
  }
}

export function assertSceneManifest(manifest: SceneManifest): SceneManifest {
  const parsed = sceneManifestCoreSchema.safeParse({
    sceneId: manifest.sceneId,
    title: manifest.title,
    domain: manifest.domain,
    strategy: manifest.strategy,
    modelTier: manifest.modelTier,
    allowedTools: manifest.allowedTools,
    policy: manifest.policy,
    memory: manifest.memory,
    knowledge: manifest.knowledge,
    degradation: manifest.degradation,
    routing: manifest.routing,
  });
  if (!parsed.success) {
    throw new SceneManifestError(
      parsed.error.issues
        .map((issue) => `${issue.path.join('.') || '<root>'}: ${issue.message}`)
        .join('; '),
      typeof manifest.sceneId === 'string' ? manifest.sceneId : undefined,
    );
  }

  const allowed = new Set(parsed.data.allowedTools);
  if (allowed.size !== parsed.data.allowedTools.length) {
    throw new SceneManifestError(
      'allowedTools contains duplicates',
      manifest.sceneId,
    );
  }

  requireTool(allowed, manifest.autoSubmitTool, manifest.sceneId, 'autoSubmitTool');
  if (manifest.autoSubmitTool && manifest.groundedOutputTool) {
    throw new SceneManifestError('Choose one structured output strategy', manifest.sceneId);
  }
  requireTool(
    allowed,
    manifest.groundedOutputTool,
    manifest.sceneId,
    'groundedOutputTool',
  );
  requireTool(
    allowed,
    manifest.fastPath?.toolName,
    manifest.sceneId,
    'fastPath',
  );
  requireTool(allowed, manifest.hitl?.toolName, manifest.sceneId, 'hitl');
  requireTool(
    allowed,
    manifest.knowledgeFallback?.toolName,
    manifest.sceneId,
    'knowledgeFallback',
  );
  for (const step of manifest.hitl?.precheck ?? []) {
    requireTool(allowed, step.toolName, manifest.sceneId, 'hitl.precheck');
  }
  for (const agent of [
    ...(manifest.multiAgent?.agents ?? []),
    ...(manifest.multiAgent === undefined
      ? []
      : [manifest.multiAgent.supervisor]),
  ]) {
    requireTool(new Set(agent.allowedTools), agent.autoSubmitTool, manifest.sceneId, agent.role);
    if ((agent.toolBinding && !agent.autoSubmitTool) || (agent.autoSubmitTool && !agent.outputSchema)) {
      throw new SceneManifestError('Role tool binding requires a terminal tool and output schema', manifest.sceneId);
    }
    for (const toolName of agent.allowedTools) {
      requireTool(allowed, toolName, manifest.sceneId, `agent ${agent.role}`);
    }
  }

  if (
    manifest.strategy === 'fast_tool_route' &&
    manifest.fastPath === undefined
  ) {
    throw new SceneManifestError(
      'fast_tool_route scenes require a fastPath plan',
      manifest.sceneId,
    );
  }
  if (manifest.strategy === 'guarded_hitl_tx' && manifest.hitl === undefined) {
    throw new SceneManifestError(
      'guarded_hitl_tx scenes require a hitl plan',
      manifest.sceneId,
    );
  }
  if (
    parsed.data.knowledge.onMissingEvidence === 'fallback_read' &&
    manifest.knowledgeFallback === undefined
  ) {
    throw new SceneManifestError(
      'fallback_read knowledge policy requires a knowledgeFallback plan',
      manifest.sceneId,
    );
  }
  if (
    manifest.strategy === 'multi_agent_orchestrator' &&
    manifest.multiAgent === undefined
  ) {
    throw new SceneManifestError(
      'multi_agent_orchestrator scenes require a multiAgent plan',
      manifest.sceneId,
    );
  }

  return manifest;
}

export function summarizeScene(manifest: SceneManifest): SceneManifestSummary {
  return {
    sceneId: manifest.sceneId,
    title: manifest.title,
    domain: manifest.domain,
    strategy: manifest.strategy,
    modelTier: manifest.modelTier,
    allowedTools: [...manifest.allowedTools],
    policy: manifest.policy,
    memory: manifest.memory,
    knowledge: manifest.knowledge,
    degradation: manifest.degradation,
    routing: manifest.routing,
    hasFastPath: manifest.fastPath !== undefined,
    hasHitl: manifest.hitl !== undefined,
    hasAsync: manifest.async !== undefined,
    hasMultiAgent: manifest.multiAgent !== undefined,
  };
}

function requireTool(
  allowed: ReadonlySet<string>,
  toolName: string | undefined,
  sceneId: string,
  label: string,
): void {
  if (toolName !== undefined && !allowed.has(toolName)) {
    throw new SceneManifestError(
      `${label} references tool ${toolName} outside allowedTools`,
      sceneId,
    );
  }
}

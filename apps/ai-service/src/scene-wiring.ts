import { createDeterministicVisionRule } from './scene-vision.js';
import { createMenuCopilotDeterministicRule } from './scenes/menu-order-copilot/script.js';

import { randomUUID } from 'node:crypto';

import {
  DeterministicMockProvider,
  HttpWeKnoraBackend,
  InMemoryWikiVersionStore,
  JavaBridgeHttpError,
  LocalWeKnoraBackend,
  PostgresWikiVersionStore,
  SEMANTIC_ROUTE_PROMPT,
  WeKnoraAdapter,
  type AsyncEventHandler,
  type ChatMessage,
  type ChatProvider,
  type ChatRequest,
  type DeterministicMockRule,
  type DeterministicMockStep,
  type JavaBridgeClient,
  type ModelGateway,
  type PostgresLedgerHandle,
  type WikiVersionStore,
} from '@dianping/ai-core';

import type { AiServiceConfig } from './config.js';
import { createDiningItineraryDeterministicRule } from './scenes/dining-itinerary-plan/index.js';
import { createDiningSmartPlanDeterministicRule } from './scenes/dining-smart-plan/index.js';
import { createMerchantOpsWorkbenchDeterministicRule } from './scenes/merchant-ops-workbench/index.js';
import { createMerchantReplyDeterministicRule } from './scenes/merchant-review-reply/index.js';
import { createMerchantRetroDeterministicRule } from './scenes/merchant-campaign-retro/index.js';
import {
  SUPPORT_ORDER_DIAGNOSIS_TOOL_NAME,
  SUPPORT_RATE_LIMIT_TOOL_NAME,
  SUPPORT_VOUCHER_RULES_TOOL_NAME,
  supportOrderDiagnosisResultSchema,
  supportRateLimitStatusSchema,
  supportRuleSearchResultSchema,
  supportTroubleshootOutputSchema,
  type SelfIdentifierResolver,
} from './scenes/support-troubleshoot/index.js';
import {
  createCompositeUgcModerationClassifier,
  createDomainEventHandler,
  createHeuristicUgcModerationClassifier,
  createJavaCommentModerator,
  createJavaDomainContentReader,
  createLlmUgcModerationClassifier,
  createWeKnoraWikiPort,
  describeUgcPersistenceGaps,
  UGC_GOVERNANCE_SCENE_ID,
  type MemoryConsolidationDirectory,
  type UgcEffectJournal,
  type UgcModerationClassifier,
  type UgcWikiPort,
} from './scenes/ugc-async-governance/index.js';
import type { UgcSqlDatabase } from './scenes/ugc-async-governance/effects.js';
import type { WikiRevisionReader } from './scenes/ugc-async-governance/wiki.js';

export interface SelfCheckProviderOptions {
  /** The dining script stages explicit allergy/taboo statements only when memory exists. */
  readonly diningStageMemory?: boolean | undefined;
}

/**
 * Deterministic provider used by `AI_SERVICE_MODE=self-check`.
 *
 * The rules drive the real Pi ReAct loop for the two grounded scenes. They only
 * ever derive their next tool call from prior real tool output and never submit
 * a business result without one; an unmatched grounded run therefore fails with
 * `StructuredResultNotSubmittedError` instead of pretending to succeed.
 */
export function createSelfCheckChatProvider(
  options: SelfCheckProviderOptions = {},
): DeterministicMockProvider {
  return new DeterministicMockProvider({
    id: 'deterministic',
    rules: [
      createDeterministicVisionRule(),
      createMenuCopilotDeterministicRule(),
      {
        when: (request) => request.systemPrompt?.startsWith(SEMANTIC_ROUTE_PROMPT) === true,
        respond: (request) => {
          const diningAllowed = request.systemPrompt?.includes('dining.smart_plan ') === true;
          const userText = lastUserText(request.messages) ?? '';
          const dining = diningAllowed && /(?:跟朋友|和朋友|约朋友|跟同事|和同事).{0,24}(?:吃饭|吃晚饭|吃午饭|吃个饭|晚饭|午饭)/u.test(userText);
          return {
            text: JSON.stringify(dining
              ? { sceneId: 'dining.smart_plan', confidence: 0.95, reason: 'group dining request' }
              : { sceneId: 'lbs.quick_find', confidence: 0, reason: 'no classifier fixture match' }),
          };
        },
      },
      createDiningSmartPlanDeterministicRule(
        options.diningStageMemory === false ? { stageMemory: false } : {},
      ),
      createDiningItineraryDeterministicRule(),
      createSupportTroubleshootDeterministicRule(),
      createMerchantOpsWorkbenchDeterministicRule(),
      createMerchantReplyDeterministicRule(),
      createMerchantRetroDeterministicRule(),
    ],
  });
}

const SUPPORT_PROMPT_MARKER = 'read-only troubleshooting agent for Dianping';
/** Stable terminal tool injected by the agent runner; not re-exported at the package root. */
const SUBMIT_STRUCTURED_RESULT_TOOL = 'submit_structured_result';
const SUPPORT_RATE_CALL_ID = '00000000-0000-4000-8000-000000000201';
const SUPPORT_ORDER_CALL_ID = '00000000-0000-4000-8000-000000000202';
const SUPPORT_RULES_CALL_ID = '00000000-0000-4000-8000-000000000203';
const SUPPORT_SUBMIT_CALL_ID = '00000000-0000-4000-8000-000000000204';

/**
 * Deterministic support rule for the self-check provider. It recognizes only
 * explicit, labeled ids and otherwise falls back to the self-scoped rate-limit
 * read, so it never guesses whose order or cooldown to inspect.
 */
export function createSupportTroubleshootDeterministicRule(): DeterministicMockRule {
  return {
    when: (request) =>
      request.systemPrompt?.includes(SUPPORT_PROMPT_MARKER) === true &&
      hasTool(request, SUPPORT_ORDER_DIAGNOSIS_TOOL_NAME) &&
      hasTool(request, SUPPORT_RATE_LIMIT_TOOL_NAME) &&
      hasTool(request, SUPPORT_VOUCHER_RULES_TOOL_NAME),
    respond: (request) => nextSupportStep(request.messages),
  };
}

function nextSupportStep(
  messages: readonly ChatMessage[],
): DeterministicMockStep {
  const failed = latestToolFailure(messages);
  if (failed !== undefined) {
    return stopText(
      `Support troubleshooting stopped because tool ${failed.name} failed: ${failed.content}`,
    );
  }

  const rateLimit = findToolResult(messages, SUPPORT_RATE_LIMIT_TOOL_NAME);
  if (rateLimit !== undefined) return rateLimitSubmission(rateLimit.content);

  const order = findToolResult(messages, SUPPORT_ORDER_DIAGNOSIS_TOOL_NAME);
  if (order !== undefined) return orderSubmission(order.content);

  const rules = findToolResult(messages, SUPPORT_VOUCHER_RULES_TOOL_NAME);
  if (rules !== undefined) return voucherRuleSubmission(rules.content);

  const plan = planSupportToolCall(lastUserText(messages));
  if (plan === undefined) {
    return stopText(
      'Support troubleshooting needs a labeled order, voucher, shop id or an SMS rate-limit question.',
    );
  }
  return {
    toolCalls: [
      {
        id:
          plan.name === SUPPORT_ORDER_DIAGNOSIS_TOOL_NAME
            ? SUPPORT_ORDER_CALL_ID
            : plan.name === SUPPORT_VOUCHER_RULES_TOOL_NAME
              ? SUPPORT_RULES_CALL_ID
              : SUPPORT_RATE_CALL_ID,
        name: plan.name,
        arguments: plan.arguments,
      },
    ],
    stopReason: 'tool_use',
  };
}

interface SupportToolPlan {
  readonly name: string;
  readonly arguments: Record<string, unknown>;
}

export function planSupportToolCall(
  rawInput: string | undefined,
): SupportToolPlan {
  const text = rawInput?.trim() ?? '';
  const shopId = labeledId(text, '门店');
  const voucherId = labeledId(text, '券');
  const orderId = labeledId(text, '订单');

  if (text.length === 0 || /验证码|限流|冷却|短信|登录/.test(text)) {
    return { name: SUPPORT_RATE_LIMIT_TOOL_NAME, arguments: {} };
  }
  if (
    shopId !== undefined &&
    /规则|能不能用|能用吗|适用范围|使用条件|核销/.test(text)
  ) {
    return {
      name: SUPPORT_VOUCHER_RULES_TOOL_NAME,
      arguments: {
        shopId,
        ...(voucherId === undefined ? {} : { voucherId }),
        question: text.slice(0, 500),
      },
    };
  }
  if (
    (/订单|抢|秒杀|资格/.test(text) ||
      (voucherId !== undefined && /券|规则|能不能用|能用吗/.test(text))) &&
    (orderId !== undefined || voucherId !== undefined || shopId !== undefined)
  ) {
    return {
      name: SUPPORT_ORDER_DIAGNOSIS_TOOL_NAME,
      arguments: {
        ...(orderId === undefined ? {} : { orderId }),
        ...(voucherId === undefined ? {} : { voucherId }),
        ...(shopId === undefined ? {} : { shopId }),
      },
    };
  }
  return { name: SUPPORT_RATE_LIMIT_TOOL_NAME, arguments: {} };
}

function labeledId(text: string, label: string): string | undefined {
  const match = new RegExp(
    `${label}\\s*(?:号|id|ID|#|:：)?\\s*(\\d{1,18})`,
    'u',
  ).exec(text);
  return match?.[1];
}

/**
 * Trusted self-identifier read for the support rate-limit tool. The Java route
 * derives the identifier from the authenticated `UserHolder`, so this adapter
 * forwards only the login token and never accepts an identifier argument.
 */
export function createJavaSelfIdentifierResolver(
  bridge: JavaBridgeClient,
): SelfIdentifierResolver {
  return async ({ authToken }) => {
    try {
      const response = await bridge.request<unknown>({
        method: 'GET',
        path: '/user/me/login-identifier',
        userToken: authToken,
      });
      const body = response.body;
      if (typeof body !== 'object' || body === null) {
        return {
          status: 'unsupported',
          reason: 'java_login_identifier_invalid_envelope',
        };
      }
      const success = Reflect.get(body, 'success');
      if (success === false) return { status: 'auth_rejected' };
      if (success !== true) {
        return {
          status: 'unsupported',
          reason: 'java_login_identifier_invalid_envelope',
        };
      }
      const data = Reflect.get(body, 'data');
      const identifier = typeof data === 'string' ? data.trim() : '';
      if (!isLoginIdentifier(identifier)) {
        return {
          status: 'unsupported',
          reason: 'java_login_identifier_missing_or_invalid',
        };
      }
      return { status: 'resolved', identifier };
    } catch (error) {
      if (
        error instanceof JavaBridgeHttpError &&
        (error.status === 401 || error.status === 403)
      ) {
        return { status: 'auth_rejected' };
      }
      return {
        status: 'unsupported',
        reason: 'java_login_identifier_unavailable',
      };
    }
  };
}

function isLoginIdentifier(value: string): boolean {
  return /^1\d{10}$/.test(value) || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

function rateLimitSubmission(content: string): DeterministicMockStep {
  const parsed = supportRateLimitStatusSchema.safeParse(readJson(content));
  if (!parsed.success) {
    return stopText(
      'support_rate_limit_cooldown returned an unreadable payload',
    );
  }
  const status = parsed.data;
  if (status.status === 'unavailable') {
    const detail = status.detail === null ? '' : `：${status.detail}`;
    return submitSupportOutput({
      answer: `无法读取当前账号的验证码冷却（${status.reason}）${detail}。`,
      topic: 'sms_rate_limit',
      findings: [],
      rateLimit: status,
      order: null,
      eligibility: null,
      evidence: [],
      evidenceGap: null,
      nextSteps: rateLimitNextSteps(status.reason),
    });
  }

  const remaining = Math.max(
    status.oneLevelRemainingSeconds,
    status.twoLevelRemainingSeconds,
    status.resendRemainingSeconds ?? 0,
  );
  const limited =
    status.oneLevelLimited || status.twoLevelLimited || remaining > 0;
  const intervalUnknown = status.resendRemainingSeconds === undefined;
  return submitSupportOutput({
    answer: limited
      ? `当前账号的短信验证码仍在冷却中，请等待 ${remaining} 秒后再试。`
      : intervalUnknown
        ? '未查询到 5 分钟或 20 分钟封禁；当前接口未提供 1 分钟发送间隔，暂不能确认可以重新获取。'
        : '当前账号的短信验证码没有未结束的冷却，可以重新获取。',
    topic: 'sms_rate_limit',
    findings: limited
      ? [
          {
            code: 'sms_cooldown_active',
            message: `验证码冷却剩余 ${remaining} 秒`,
            severity: 'warning',
          },
        ]
      : [],
    rateLimit: status,
    order: null,
    eligibility: null,
    evidence: [],
    evidenceGap: intervalUnknown
      ? { reason: '未提供 1 分钟发送间隔状态' }
      : null,
    nextSteps: limited
      ? ['等待冷却结束后重新发送验证码']
      : intervalUnknown
        ? ['等待至少 1 分钟后重试']
        : ['可以直接重新获取验证码'],
  });
}

function rateLimitNextSteps(reason: string): readonly string[] {
  switch (reason) {
    case 'auth_rejected':
      return ['请重新登录后再试'];
    case 'self_identifier_unsupported':
      return ['需要 Java 提供可信的自助标识读取接口后再查询'];
    case 'self_identifier_invalid':
    case 'self_scope_mismatch':
      return ['请通过人工客服核对账号后再试'];
    default:
      return ['稍后重试或联系人工客服'];
  }
}

function orderSubmission(content: string): DeterministicMockStep {
  const parsed = supportOrderDiagnosisResultSchema.safeParse(readJson(content));
  if (!parsed.success) {
    return stopText('support_order_diagnosis returned an unreadable payload');
  }
  const diagnosis = parsed.data;
  const order = diagnosis.order;
  const eligibility = diagnosis.eligibility;
  const topic =
    order !== null
      ? 'order_status'
      : eligibility !== null
        ? 'seckill_eligibility'
        : 'unknown';

  let answer: string;
  if (order !== null) {
    answer = `订单 ${order.orderId} 当前状态：${order.statusLabel}。`;
  } else if (eligibility !== null) {
    answer = eligibility.eligible
      ? `优惠券 ${eligibility.voucherId} 当前具备秒杀资格。`
      : `优惠券 ${eligibility.voucherId} 当前不具备秒杀资格。`;
  } else {
    answer =
      diagnosis.reason === null
        ? '只读诊断没有返回可确认的结果。'
        : `只读诊断未完成：${diagnosis.reason}`;
  }
  const findingText = diagnosis.findings
    .slice(0, 3)
    .map((finding) => finding.message)
    .join(' ');
  if (findingText.length > 0 && answer.length + findingText.length < 1_900) {
    answer = `${answer} ${findingText}`;
  }

  return submitSupportOutput({
    answer: answer.slice(0, 2_000),
    topic,
    findings: diagnosis.findings,
    rateLimit: null,
    order,
    eligibility,
    evidence: [],
    evidenceGap: null,
    nextSteps: topic === 'unknown' ? ['补充订单号、券号或门店号后重试'] : [],
  });
}

function voucherRuleSubmission(content: string): DeterministicMockStep {
  const parsed = supportRuleSearchResultSchema.safeParse(readJson(content));
  if (!parsed.success) {
    return stopText(
      'support_voucher_rule_search returned an unreadable payload',
    );
  }
  const result = parsed.data;
  if (result.status === 'gap') {
    return submitSupportOutput({
      answer: `未检索到可引用的门店规则（${result.gapReason}）。`,
      topic: 'voucher_rules',
      findings: [],
      rateLimit: null,
      order: null,
      eligibility: null,
      evidence: [],
      evidenceGap: { reason: result.gapReason },
      nextSteps: ['以门店现场或官方客服的解释为准'],
    });
  }

  const excerpt = result.slices[0]?.content.slice(0, 1_200) ?? '';
  return submitSupportOutput({
    answer: `已检索到该门店的版本化规则。${excerpt}`.slice(0, 2_000),
    topic: 'voucher_rules',
    findings: [],
    rateLimit: null,
    order: null,
    eligibility: null,
    evidence: [result.docVersionHash],
    evidenceGap: null,
    nextSteps: [],
  });
}

function submitSupportOutput(output: unknown): DeterministicMockStep {
  const parsed = supportTroubleshootOutputSchema.safeParse(output);
  if (!parsed.success) {
    return stopText('Deterministic support output failed schema validation');
  }
  return {
    toolCalls: [
      {
        id: SUPPORT_SUBMIT_CALL_ID,
        name: SUBMIT_STRUCTURED_RESULT_TOOL,
        arguments: { ...parsed.data } as unknown as Record<string, unknown>,
      },
    ],
    stopReason: 'tool_use',
  };
}

function stopText(text: string): DeterministicMockStep {
  return { text, stopReason: 'stop' };
}

function hasTool(request: ChatRequest, name: string): boolean {
  return request.tools?.some((tool) => tool.name === name) === true;
}

function findToolResult(
  messages: readonly ChatMessage[],
  name: string,
): Extract<ChatMessage, { role: 'tool' }> | undefined {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message?.role === 'tool' && message.name === name) return message;
  }
  return undefined;
}

function latestToolFailure(
  messages: readonly ChatMessage[],
): Extract<ChatMessage, { role: 'tool' }> | undefined {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message?.role !== 'tool') continue;
    return message.isError === true ? message : undefined;
  }
  return undefined;
}

function lastUserText(messages: readonly ChatMessage[]): string | undefined {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message?.role === 'user') return message.content;
  }
  return undefined;
}

function readJson(content: string): unknown {
  try {
    return JSON.parse(content) as unknown;
  } catch {
    return undefined;
  }
}

export type KnowledgeStack = {
  readonly adapter: WeKnoraAdapter;
  readonly reader: WikiRevisionReader;
  readonly durability: 'durable' | 'ephemeral';
  initialize(): Promise<void>;
};

/**
 * One version store, one backend and one adapter shared by the runtime and the
 * UGC refresher. Remote mode uses one HTTP backend for both writes and reads,
 * so the refresher merges against the same authoritative revision chain the
 * runtime cites.
 */
export function createKnowledgeStack(options: {
  readonly config: AiServiceConfig['knowledge'];
  readonly postgres?: PostgresLedgerHandle | undefined;
  readonly clock: () => Date;
}): KnowledgeStack | undefined {
  const { config } = options;
  if (config.status === 'disabled') return undefined;
  const clock = { now: options.clock };

  if (config.backend === 'remote') {
    const backend = new HttpWeKnoraBackend({
      baseUrl: config.baseUrl,
      apiKey: config.apiKey,
    });
    return {
      adapter: new WeKnoraAdapter({ backend, clock }),
      reader: backend,
      durability: 'durable',
      initialize: async () => {},
    };
  }

  const store: WikiVersionStore =
    options.postgres === undefined
      ? new InMemoryWikiVersionStore()
      : new PostgresWikiVersionStore(options.postgres.pool);
  const backend = new LocalWeKnoraBackend(store);
  return {
    adapter: new WeKnoraAdapter({ backend, clock }),
    reader: backend,
    durability: options.postgres === undefined ? 'ephemeral' : 'durable',
    initialize: async () => {
      if (store instanceof PostgresWikiVersionStore) await store.initialize();
    },
  };
}

/**
 * Live moderation goes through a budget-governed gateway call. The gateway has
 * no usage-ledger sink, because moderation is not a user run; the shared
 * `BudgetGate` still reserves, checks and settles every call.
 */
export function createModerationClassifier(options: {
  readonly mode: 'self-check' | 'live';
  readonly gateway?: ModelGateway | undefined;
  readonly model: string;
  readonly userId?: string | undefined;
}): UgcModerationClassifier {
  const heuristic = createHeuristicUgcModerationClassifier();
  if (options.mode !== 'live' || options.gateway === undefined)
    return heuristic;
  return createCompositeUgcModerationClassifier({
    llm: createLlmUgcModerationClassifier({
      provider: createGatewayChatProvider({
        gateway: options.gateway,
        model: options.model,
        ...(options.userId === undefined ? {} : { userId: options.userId }),
      }),
      model: options.model,
    }),
    heuristic,
  });
}

export function createGatewayChatProvider(options: {
  readonly gateway: ModelGateway;
  readonly model: string;
  readonly userId?: string | undefined;
}): ChatProvider {
  const userId = options.userId ?? 'ai-service-moderation';
  return {
    id: 'governed-gateway',
    async complete(request: ChatRequest) {
      const input = lastUserText(request.messages);
      if (input === undefined) {
        throw new Error('Moderation gateway requires a user message');
      }
      const result = await options.gateway.run({
        runId: randomUUID(),
        userId,
        sceneId: UGC_GOVERNANCE_SCENE_ID,
        strategy: 'async_event_pipeline',
        modelTier: 'balanced',
        input,
        ...(request.systemPrompt === undefined
          ? {}
          : { systemPrompt: request.systemPrompt }),
        maxTurns: 1,
        maxTokens: request.maxTokens ?? 256,
        estimatedCostUsd: 0,
        ...(request.signal === undefined ? {} : { signal: request.signal }),
      });
      return {
        text: result.text,
        toolCalls: [],
        usage: result.usage,
        provider: 'governed-gateway',
        model: options.model,
        stopReason: 'stop',
      };
    },
  };
}

export type UgcGovernanceWiring = {
  readonly handler: AsyncEventHandler;
  readonly effects: UgcEffectJournal;
  readonly wiki: UgcWikiPort;
  readonly gaps: readonly string[];
};

export function createUgcGovernanceWiring(options: {
  readonly bridge: JavaBridgeClient;
  readonly knowledge: KnowledgeStack;
  readonly effects: UgcEffectJournal;
  readonly classifier: UgcModerationClassifier;
  readonly clock: () => Date;
  readonly allowEphemeralBackends: boolean;
  readonly logger?: Pick<Console, 'warn' | 'error'> | undefined;
}): UgcGovernanceWiring {
  const wiki = createWeKnoraWikiPort({
    adapter: options.knowledge.adapter,
    reader: options.knowledge.reader,
    durability: options.knowledge.durability,
  });
  const handler = createDomainEventHandler({
    effects: options.effects,
    content: createJavaDomainContentReader({ bridge: options.bridge }),
    moderator: createJavaCommentModerator({ bridge: options.bridge }),
    classifier: options.classifier,
    wiki,
    clock: options.clock,
    ...(options.allowEphemeralBackends ? { allowEphemeralBackends: true } : {}),
    ...(options.logger === undefined ? {} : { logger: options.logger }),
  });
  return {
    handler,
    effects: options.effects,
    wiki,
    gaps: describeUgcPersistenceGaps({
      effects: options.effects,
      wiki,
    }),
  };
}

export type MemoryUserDirectory = MemoryConsolidationDirectory & {
  initialize(): Promise<void>;
  record(userId: string): Promise<void>;
};

const MEMORY_DIRECTORY_SQL = `
CREATE TABLE IF NOT EXISTS ai_memory_user_directory (
  user_id text PRIMARY KEY,
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now()
);
`.trim();

/**
 * Durable discovery index for offline consolidation. It stores the raw Java
 * user id because `Mem0Adapter.consolidate` hashes it internally; reversing the
 * staging-store hash is impossible, so the authenticated identity is recorded
 * here instead. Non-Java ids are never written.
 */
export function createPostgresMemoryUserDirectory(
  db: UgcSqlDatabase,
): MemoryUserDirectory {
  return {
    async initialize() {
      await db.query(MEMORY_DIRECTORY_SQL);
    },
    async record(userId) {
      if (!isJavaUserId(userId)) return;
      await db.query(
        `INSERT INTO ai_memory_user_directory (user_id)
         VALUES ($1)
         ON CONFLICT (user_id) DO UPDATE
           SET last_seen_at = clock_timestamp()`,
        [userId],
      );
    },
    async listUserIds() {
      const result = await db.query(
        `SELECT user_id FROM ai_memory_user_directory ORDER BY user_id`,
      );
      return result.rows
        .map((row) => row['user_id'])
        .filter((value): value is string => typeof value === 'string');
    },
  };
}

export function createEmptyMemoryConsolidationDirectory(): MemoryConsolidationDirectory {
  return { listUserIds: async () => [] };
}

/** Authenticated or broker-delivered event identities, never arbitrary input. */
export function eventIdentityUserIds(input: unknown): readonly string[] {
  if (typeof input !== 'object' || input === null) return [];
  const payload = Reflect.get(input, 'payload');
  if (typeof payload !== 'object' || payload === null) return [];
  const userIds = new Set<string>();
  for (const key of ['userId', 'authorId'] as const) {
    const candidate = Reflect.get(payload, key);
    if (typeof candidate === 'string' && isJavaUserId(candidate)) {
      userIds.add(candidate);
    }
  }
  return [...userIds];
}

function isJavaUserId(value: string): boolean {
  return /^[1-9]\d{0,17}$/.test(value);
}

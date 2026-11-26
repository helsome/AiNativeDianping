import { rateLimitStatusResponseSchema } from '@dianping/contracts';
import {
  defineTool,
  JavaBridgeHttpError,
  type JavaBridgeClient,
  type KnowledgeEvidencePort,
  type ToolDefinition,
  type ToolExecutionContext,
} from '@dianping/ai-core';

import { evaluateSeckillEligibility } from '../seckill-guarded-buy/eligibility.js';
import {
  fetchOwnOrder,
  fetchSeckillPrecheck,
  fetchShopVouchers,
  selectSeckillVoucher,
  SeckillToolError,
  SeckillVoucherSelectionError,
} from '../seckill-guarded-buy/java.js';
import { toOrderCard } from '../seckill-guarded-buy/presentation.js';
import {
  selfIdentifierResolutionSchema,
  supportOrderDiagnosisInputSchema,
  supportOrderDiagnosisResultSchema,
  supportRateLimitInputSchema,
  supportRateLimitStatusSchema,
  supportRuleSearchResultSchema,
  supportVoucherRulesInputSchema,
  SUPPORT_ORDER_DIAGNOSIS_TOOL_NAME,
  SUPPORT_RATE_LIMIT_TOOL_NAME,
  SUPPORT_VOUCHER_RULES_TOOL_NAME,
  type SelfIdentifierResolution,
  type SupportFinding,
  type SupportOrderDiagnosisResult,
} from './schema.js';

export type SelfIdentifierResolver = (input: {
  authToken: string;
  userId: string;
}) => Promise<SelfIdentifierResolution>;

export interface SupportTroubleshootDeps {
  bridge: JavaBridgeClient;
  knowledge?: KnowledgeEvidencePort | undefined;
  resolveSelfIdentifier?: SelfIdentifierResolver | undefined;
  clock?: (() => Date) | undefined;
}

export class SupportToolError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status = 400,
  ) {
    super(message);
    this.name = 'SupportToolError';
  }
}

export function createSupportTroubleshootTools(
  deps: SupportTroubleshootDeps,
): ToolDefinition[] {
  return [
    createSupportOrderDiagnosisTool(deps),
    createSupportRateLimitTool(deps),
    createSupportVoucherRulesTool(deps),
  ];
}

export function createSupportOrderDiagnosisTool(
  deps: SupportTroubleshootDeps,
): ToolDefinition {
  return defineTool({
    name: SUPPORT_ORDER_DIAGNOSIS_TOOL_NAME,
    description:
      'Read-only diagnosis for one order id or one voucher/shop: Java order status plus seckill eligibility reasons. Never writes.',
    permission: 'read',
    requiresAuth: true,
    inputSchema: supportOrderDiagnosisInputSchema,
    async execute(input, context) {
      const authToken = requireAuth(context);
      if (
        input.orderId === undefined &&
        input.voucherId === undefined &&
        input.shopId === undefined
      ) {
        throw new SupportToolError(
          'support_order_diagnosis_input_required',
          '排障需要 orderId、voucherId 或 shopId 中至少一个',
        );
      }

      const findings: SupportFinding[] = [];
      let order: SupportOrderDiagnosisResult['order'] = null;
      let eligibility: SupportOrderDiagnosisResult['eligibility'] = null;
      let diagnosed = false;
      let notFoundReason: string | null = null;
      let failureReason: string | null = null;

      if (input.orderId !== undefined) {
        try {
          const raw = await fetchOwnOrder(
            deps.bridge,
            input.orderId,
            authToken,
            context.signal,
          );
          if (raw === null) {
            notFoundReason = `未查到订单 ${input.orderId}`;
            findings.push({
              code: 'order_not_found',
              message:
                '未查到该订单；若刚刚秒杀成功，异步落库可能尚未完成，请稍后重试，不要重复下单。',
              severity: 'info',
            });
          } else {
            order = toOrderCard(raw);
            diagnosed = true;
            findings.push(orderFinding(order.status, order.orderId));
          }
        } catch (error) {
          failureReason = messageOf(error);
        }
      }

      const targetVoucherId = input.voucherId;
      if (
        failureReason === null &&
        (targetVoucherId !== undefined || input.shopId !== undefined)
      ) {
        try {
          let voucherId = targetVoucherId;
          let title: string | null = null;
          if (input.shopId !== undefined) {
            const vouchers = await fetchShopVouchers(
              deps.bridge,
              input.shopId,
              authToken,
              context.signal,
            );
            if (voucherId === undefined) {
              voucherId = selectSeckillVoucher(vouchers).id;
            }
            title =
              vouchers.find((voucher) => voucher.id === voucherId)?.title ??
              null;
          }
          if (voucherId !== undefined) {
            const precheck = await fetchSeckillPrecheck(
              deps.bridge,
              voucherId,
              authToken,
              context.signal,
            );
            const evaluation = evaluateSeckillEligibility({ precheck });
            eligibility = {
              voucherId,
              title,
              eligible: evaluation.eligible,
              reasons: evaluation.reasons,
              warnings: evaluation.warnings,
              stock: precheck.stock,
              inWindow: precheck.inWindow,
              hasBought: precheck.hasBought,
              serverTime: precheck.serverTime,
            };
            diagnosed = true;
            findings.push(
              ...evaluation.reasons.map((reason): SupportFinding => ({
                code: reason.code,
                message: reason.message,
                severity: 'blocking',
              })),
              ...evaluation.warnings.map((warning): SupportFinding => ({
                code: warning.code,
                message: warning.message,
                severity: 'warning',
              })),
            );
            if (evaluation.eligible) {
              findings.push({
                code: 'seckill_eligible',
                message: '当前具备秒杀资格，可以发起锁券提案',
                severity: 'info',
              });
            }
          }
        } catch (error) {
          if (
            error instanceof SeckillVoucherSelectionError ||
            (error instanceof SeckillToolError &&
              error.code === 'seckill_precheck_rejected')
          ) {
            notFoundReason = messageOf(error);
            findings.push({
              code: 'seckill_target_not_found',
              message: messageOf(error),
              severity: 'info',
            });
          } else {
            failureReason = messageOf(error);
          }
        }
      }

      const status: SupportOrderDiagnosisResult['status'] =
        failureReason !== null
          ? 'unavailable'
          : diagnosed
            ? 'ok'
            : notFoundReason !== null
              ? 'not_found'
              : 'unavailable';
      const result = supportOrderDiagnosisResultSchema.parse({
        status,
        order,
        eligibility,
        findings,
        reason: failureReason ?? notFoundReason,
        checkedAt: nowIso(deps),
      });
      return { content: JSON.stringify(result), data: result };
    },
  });
}

export function createSupportRateLimitTool(
  deps: SupportTroubleshootDeps,
): ToolDefinition {
  const resolver =
    deps.resolveSelfIdentifier ??
    createDefaultSelfIdentifierResolver(deps.bridge);
  return defineTool({
    name: SUPPORT_RATE_LIMIT_TOOL_NAME,
    description:
      "Read the authenticated user's own SMS verification-code cooldowns. No arbitrary identifier input is accepted.",
    permission: 'read',
    requiresAuth: true,
    inputSchema: supportRateLimitInputSchema,
    async execute(_input, context) {
      const authToken = context.authToken?.trim();
      if (authToken === undefined || authToken === '') {
        return unavailableRateLimit(deps, 'auth_required', null);
      }
      const rawResolution = await resolver({
        authToken,
        userId: context.userId,
      }).catch(() => undefined);
      const resolution =
        selfIdentifierResolutionSchema.safeParse(rawResolution);
      if (!resolution.success) {
        return unavailableRateLimit(
          deps,
          'self_identifier_invalid',
          'self-identifier resolver returned an invalid shape',
        );
      }
      if (resolution.data.status === 'auth_rejected') {
        return unavailableRateLimit(deps, 'auth_rejected', null);
      }
      if (resolution.data.status === 'unsupported') {
        return unavailableRateLimit(
          deps,
          'self_identifier_unsupported',
          resolution.data.reason,
        );
      }
      if (!isLoginIdentifier(resolution.data.identifier)) {
        return unavailableRateLimit(deps, 'self_identifier_invalid', null);
      }

      try {
        const response = await deps.bridge.request({
          method: 'GET',
          path: '/internal/user/rate-limit-status',
          query: { identifier: resolution.data.identifier },
          ...(context.signal === undefined ? {} : { signal: context.signal }),
        });
        const parsed = rateLimitStatusResponseSchema.safeParse(response.body);
        if (!parsed.success || parsed.data.success !== true) {
          return unavailableRateLimit(
            deps,
            'rate_limit_read_failed',
            parsed.success
              ? (parsed.data.errorMsg ?? 'Java rate-limit read failed')
              : 'Java rate-limit response was invalid',
          );
        }
        const status = parsed.data.data;
        if (
          status === null ||
          status === undefined ||
          status.identifier !== resolution.data.identifier
        ) {
          return unavailableRateLimit(
            deps,
            'self_scope_mismatch',
            'Java returned a cooldown for a different identifier',
          );
        }
        const result = supportRateLimitStatusSchema.parse({
          status: 'ok',
          identifierMasked: maskIdentifier(status.identifier),
          oneLevelLimited: status.oneLevelLimited,
          oneLevelRemainingSeconds: status.oneLevelRemainingSeconds,
          twoLevelLimited: status.twoLevelLimited,
          twoLevelRemainingSeconds: status.twoLevelRemainingSeconds,
          smsCodeCountLast5Minutes: status.smsCodeCountLast5Minutes,
          ...(status.resendRemainingSeconds === undefined
            ? {}
            : { resendRemainingSeconds: status.resendRemainingSeconds }),
          checkedAt: nowIso(deps),
        });
        return { content: JSON.stringify(result), data: result };
      } catch (error) {
        return unavailableRateLimit(
          deps,
          'rate_limit_read_failed',
          messageOf(error),
        );
      }
    },
  });
}

export function createSupportVoucherRulesTool(
  deps: SupportTroubleshootDeps,
): ToolDefinition {
  return defineTool({
    name: SUPPORT_VOUCHER_RULES_TOOL_NAME,
    description:
      'Search versioned WeKnora shop knowledge for one voucher rule question. Returns a 64-hex docVersionHash or an explicit evidence gap.',
    permission: 'read',
    inputSchema: supportVoucherRulesInputSchema,
    async execute(input, context) {
      const voucherId = input.voucherId ?? null;
      if (deps.knowledge === undefined) {
        return ruleGap(
          deps,
          input.shopId,
          voucherId,
          'knowledge_port_unconfigured',
        );
      }
      context.signal?.throwIfAborted();
      try {
        const query = [
          voucherId === null ? '' : `优惠券 ${voucherId}`,
          input.question,
          '使用规则',
        ]
          .filter((part) => part !== '')
          .join(' ');
        const result = await deps.knowledge.searchWithEvidence(query, {
          shopId: input.shopId,
          sourceTypes: ['voucher_rule'],
        });
        if (result.status === 'unavailable') {
          return ruleGap(deps, input.shopId, voucherId, result.gapReason);
        }
        if (!/^[a-f0-9]{64}$/.test(result.docVersionHash)) {
          return ruleGap(
            deps,
            input.shopId,
            voucherId,
            'invalid_doc_version_hash',
          );
        }
        const cited = supportRuleSearchResultSchema.parse({
          status: 'cited',
          shopId: input.shopId,
          voucherId,
          docVersionHash: result.docVersionHash,
          slices: result.slices.slice(0, 3).map((slice) => ({
            sliceId: slice.sliceId.slice(0, 128),
            sourceType: slice.sourceType,
            sourceIds: slice.sourceIds.slice(0, 10),
            content: slice.content.slice(0, 2_000),
          })),
          checkedAt: nowIso(deps),
        });
        return { content: JSON.stringify(cited), data: cited };
      } catch (error) {
        return ruleGap(
          deps,
          input.shopId,
          voucherId,
          `knowledge_search_failed:${messageOf(error).slice(0, 120)}`,
        );
      }
    },
  });
}

function createDefaultSelfIdentifierResolver(
  bridge: JavaBridgeClient,
): SelfIdentifierResolver {
  return async ({ authToken }) => {
    try {
      const response = await bridge.request<{ success?: boolean }>({
        method: 'GET',
        path: '/user/me',
        userToken: authToken,
      });
      if (response.body?.success === false) return { status: 'auth_rejected' };
      // Java /user/me exposes id, nickName and icon only. Without a trusted
      // self-identifier we must not query the internal rate-limit reader.
      return {
        status: 'unsupported',
        reason: 'java_user_profile_exposes_no_login_identifier',
      };
    } catch (error) {
      if (
        error instanceof JavaBridgeHttpError &&
        (error.status === 401 || error.status === 403)
      ) {
        return { status: 'auth_rejected' };
      }
      return {
        status: 'unsupported',
        reason: 'java_user_me_unavailable',
      };
    }
  };
}

function unavailableRateLimit(
  deps: SupportTroubleshootDeps,
  reason: Extract<
    ReturnType<typeof supportRateLimitStatusSchema.parse>,
    { status: 'unavailable' }
  >['reason'],
  detail: string | null,
): { content: string; data: unknown } {
  const result = supportRateLimitStatusSchema.parse({
    status: 'unavailable',
    reason,
    detail: detail === null ? null : detail.slice(0, 300),
    checkedAt: nowIso(deps),
  });
  return { content: JSON.stringify(result), data: result };
}

function ruleGap(
  deps: SupportTroubleshootDeps,
  shopId: string,
  voucherId: string | null,
  gapReason: string,
): { content: string; data: unknown } {
  const result = supportRuleSearchResultSchema.parse({
    status: 'gap',
    shopId,
    voucherId,
    gapReason: gapReason.slice(0, 200),
    checkedAt: nowIso(deps),
  });
  return { content: JSON.stringify(result), data: result };
}

function orderFinding(status: number, orderId: string): SupportFinding {
  switch (status) {
    case 1:
      return {
        code: 'order_unpaid',
        message: `订单 ${orderId} 已创建但尚未支付`,
        severity: 'warning',
      };
    case 2:
      return {
        code: 'order_paid',
        message: `订单 ${orderId} 已支付，可到店核销`,
        severity: 'info',
      };
    case 3:
      return {
        code: 'order_used',
        message: `订单 ${orderId} 已核销`,
        severity: 'info',
      };
    case 4:
      return {
        code: 'order_cancelled',
        message: `订单 ${orderId} 已取消`,
        severity: 'warning',
      };
    case 5:
      return {
        code: 'order_refunding',
        message: `订单 ${orderId} 退款处理中`,
        severity: 'warning',
      };
    default:
      return {
        code: 'order_refunded',
        message: `订单 ${orderId} 已退款`,
        severity: 'info',
      };
  }
}

function requireAuth(context: ToolExecutionContext): string {
  const token = context.authToken?.trim();
  if (token === undefined || token === '') {
    throw new SupportToolError(
      'support_auth_required',
      '排障读取需要已认证的用户令牌',
      401,
    );
  }
  return token;
}

function isLoginIdentifier(value: string): boolean {
  return /^1\d{10}$/.test(value) || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

function maskIdentifier(value: string): string {
  const at = value.indexOf('@');
  if (at > 0) {
    const local = value.slice(0, at);
    const domain = value.slice(at);
    return `${local.slice(0, 1)}***${domain}`;
  }
  if (value.length <= 4) return '***';
  return `${value.slice(0, 3)}****${value.slice(-4)}`;
}

function nowIso(deps: SupportTroubleshootDeps): string {
  return (deps.clock ?? (() => new Date()))().toISOString();
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

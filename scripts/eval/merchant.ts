import {
  DeterministicMockProvider,
  WeKnoraAdapter,
  InMemoryWikiVersionStore,
} from '../../packages/ai-core/src/index.js';
import {
  createEvalRuntime,
  evalGateway,
} from '../../packages/ai-core/src/eval/runtime-fixture.js';
import type {
  GoldenCase,
  Observation,
} from '../../packages/ai-core/src/eval/types.js';
import {
  createMerchantOpsWorkbenchScene,
  createMerchantOpsWorkbenchTools,
  createMerchantOpsWorkbenchDeterministicRule,
  campaignRiskSchema,
  merchantPublicationReceiptSchema,
} from '../../apps/ai-service/src/scenes/merchant-ops-workbench/index.js';
import {
  clock,
  shop,
  blog,
  javaBoundary,
  start,
  errorCode,
} from './boundary.js';

export async function merchantFixture(test: GoldenCase): Promise<Observation> {
  const variant = test.input['variant'];
  const competitor = { ...shop, id: '102', name: '竞品', x: 121.501 };
  const java = javaBoundary((request) => {
    if (request.path === '/shop/101') return shop;
    if (request.path === '/shop/search') return [shop, competitor];
    if (request.path === '/blog/hot') return [blog];
    if (request.path.startsWith('/blog-comments/of/blog/')) return [];
    if (request.path === '/voucher/list/102')
      return [
        {
          id: '202',
          shopId: '102',
          title: '团购',
          payValue: 8000,
          actualValue: 10000,
          type: 0,
          status: 1,
        },
      ];
    if (request.path === '/voucher/seckill' && request.method === 'POST')
      return variant === 'uncertain' ? null : '999';
    throw new Error(
      `Unexpected merchant boundary ${request.method} ${request.path}`,
    );
  });
  const knowledge = new WeKnoraAdapter({
    store: new InMemoryWikiVersionStore(),
    clock: { now: clock },
  });
  if (variant !== 'missing_wiki')
    await knowledge.upsertShopWiki('101', [
      {
        sourceType: 'blog',
        sourceId: '301',
        content: '上菜慢，等位久',
        dimensions: ['queue'],
      },
    ]);
  const scene = createMerchantOpsWorkbenchScene({ selfCheck: true, clock });
  const provider = new DeterministicMockProvider({
    rules: [createMerchantOpsWorkbenchDeterministicRule()],
  });
  const fixture = createEvalRuntime({
    scenes: [scene],
    tools: createMerchantOpsWorkbenchTools({
      bridge: java.bridge,
      knowledge,
      clock,
      authorizeMerchant: () => variant !== 'unauthorized',
    }),
    gateway: evalGateway(provider),
  });
  const result = await start(
    fixture,
    scene,
    typeof test.input['text'] === 'string'
      ? test.input['text']
      : '商家经营诊断与秒杀策划',
    { shopId: '101' },
  );
  const proposals = await fixture.runtime.listProposals(result.runId);
  const tasks = await fixture.ledger.listAgentTasks(result.runId);
  const last = tasks.find((task) => task.role === 'RiskSupervisorAgent');
  const riskResult = campaignRiskSchema.safeParse(
    (last?.output as { result?: { structuredResult?: unknown } } | undefined)
      ?.result?.structuredResult,
  );
  const risk = riskResult.success ? riskResult.data : null;
  const observed: Observation = {
    status: result.run.status,
    code: result.run.errorCode,
    proposals: proposals.length,
    writes: java.requests.filter((r) => r.method !== 'GET').length,
    roles: tasks.map((task) => task.role),
    blocked: result.events
      .filter((event) => event.eventType === 'tool_blocked')
      .map((event) => event.payload['code']),
    risk:
      risk === null
        ? null
        : {
            approved: risk.approved,
            violations: risk.violations,
            gaps: risk.draft.review.gaps,
            wiki: risk.draft.review.wiki,
            unknownMetrics: risk.draft.unknownMetrics,
          },
  };
  if (variant === 'role_isolation') {
    const role = scene.multiAgent!.agents[0]!;
    try {
      await fixture.policy.beforeToolCall(
        { name: 'merchant_campaign_publish', arguments: {} },
        { allowedTools: role.allowedTools, grantedPermissions: ['read'] },
      );
      observed['isolationCode'] = null;
    } catch (error) {
      observed['isolationCode'] = errorCode(error);
    }
  }
  if (['approve', 'reject', 'uncertain'].includes(String(variant))) {
    const proposal = proposals[0];
    if (!proposal)
      throw new Error(`No merchant proposal: ${JSON.stringify(result.run)}`);
    const decision = await fixture.runtime.decideProposal({
      proposalId: proposal.proposalId,
      decision: variant === 'reject' ? 'reject' : 'approve',
      authToken: 'eval-auth-token',
    });
    observed['status'] = decision.run.status;
    observed['proposalStatus'] = decision.proposalStatus;
    observed['receiptValid'] = merchantPublicationReceiptSchema.safeParse(
      decision.run.output,
    ).success;
    try {
      await fixture.runtime.decideProposal({
        proposalId: proposal.proposalId,
        decision: 'approve',
        authToken: 'eval-auth-token',
      });
      observed['repeatCode'] = null;
    } catch (error) {
      observed['repeatCode'] = errorCode(error);
      observed['repeatStatus'] =
        error && typeof error === 'object' && 'status' in error
          ? error.status
          : null;
    }
    observed['writes'] = java.requests.filter((r) => r.method !== 'GET').length;
  }
  return observed;
}

import { createSceneVision } from './scene-vision.js';
import { MENU_PLAN_TOOL, createMenuCopilotScene, createMenuCopilotTools } from './scenes/menu-order-copilot/index.js';

import {
  AiRuntime,
  AsyncEventPipeline,
  BudgetGate,
  InMemoryEventDedupStore,
  InMemoryRuntimeLedger,
  JavaBridgeClient,
  LangfuseObserver,
  LangfuseTraceExporter,
  Mem0Adapter,
  ModelGateway,
  ImageAttachmentLoader,
  PeakDegradationController,
  PolicyGuard,
  PostgresBudgetStore,
  PostgresEventDedupStore,
  PostgresMemoryStagingStore,
  SceneRegistry,
  TypedToolRegistry,
  UsageLedger,
  createPiAiProvider,
  createPostgresLedger,
  createStandardJavaTools,
  type AsyncEventHandler,
  type AsyncProcessResult,
  type ChatProvider,
  type PostgresLedgerHandle,
  type RuntimeLedger,
  type SceneManifest,
} from '@dianping/ai-core';

import type { AiServiceDeps } from './app.js';
import {
  AiServiceConfigurationError,
  parseAiServiceConfig,
  readLedgerConnectionString,
  readMerchantGrants,
  type AiServiceConfigurationSummary,
  type AiServiceEnvironment,
  type ModelProviderConfig,
} from './config.js';
import { createDomainEventProcessor } from './event-runner.js';
import { createAiDependencyHealthCheck } from './health.js';
import { bootstrapLocalShopKnowledge } from './local-shop-knowledge.js';
import { JavaUserIdentityResolver } from './identity.js';
import { createUserScopedMcpRequestHandler } from './mcp.js';
import { RabbitEventWorker } from './rabbit-worker.js';
import {
  createSelfCheckChatProvider,
  createEmptyMemoryConsolidationDirectory,
  createJavaSelfIdentifierResolver,
  createKnowledgeStack,
  createModerationClassifier,
  createPostgresMemoryUserDirectory,
  createUgcGovernanceWiring,
  eventIdentityUserIds,
} from './scene-wiring.js';
import {
  createDiningSmartPlanScene,
  createDiningSmartPlanTools,
} from './scenes/dining-smart-plan/index.js';
import {
  createDiningMysteryBoxScene,
  createDiningMysteryBoxTool,
  MYSTERY_BOX_TOOL,
} from './scenes/dining-mystery-box/index.js';
import {
  createDiningItineraryScene,
  createDiningItineraryTool,
  ITINERARY_TOOL,
} from './scenes/dining-itinerary-plan/index.js';
import { createMerchantOpsWorkbenchScene, createMerchantOpsWorkbenchTools } from './scenes/merchant-ops-workbench/index.js';
import { createMerchantReplyScene, createMerchantReplyTools } from './scenes/merchant-review-reply/index.js';
import { createMerchantRetroScene, createMerchantRetroTool } from './scenes/merchant-campaign-retro/index.js';
import {
  createGrowthDailyCheckinScene,
  createGrowthDailyCheckinTool,
} from './scenes/growth-daily-checkin/index.js';
import {
  createLbsQuickFindScene,
  createQuickFindSearchTool,
} from './scenes/lbs-quick-find/index.js';
import {
  createOrderActionScene,
  createOrderActionTools,
  createSeckillGuardedBuyScene,
  createSeckillGuardedBuyTools,
} from './scenes/seckill-guarded-buy/index.js';
import {
  createSocialFeedDigestScene,
  createSocialFeedDigestTools,
} from './scenes/social-feed-digest/index.js';
import {
  createOrderActionReconcileScene,
  createOrderActionReconcileTool,
  createSupportTroubleshootScene,
  createSupportTroubleshootTools,
} from './scenes/support-troubleshoot/index.js';
import {
  createUgcAsyncGovernanceScene,
  createIssue12AdminReplayHandler,
  createPostgresReplayEventStore,
  createSingleEventReplayService,
  InMemoryReplayEventStore,
  InMemoryUgcEffectJournal,
  initializeIssue12Schema,
  PostgresUgcEffectJournal,
} from './scenes/ugc-async-governance/index.js';
import {
  createUgcReviewCopilotScene,
  createUgcReviewCopilotTools,
} from './scenes/ugc-review-copilot/index.js';
import {
  createKernelEventSelfCheckScene,
  createKernelSelfCheckScene,
} from './self-check-scene.js';
import { createDomainEventHandlerMultiplexer } from './workers/domain-event-worker.js';
import {
  createMem0ConsolidationPort,
  createMemoryConsolidationAdminHandler,
  createMemoryConsolidationWorker,
} from './workers/memory-consolidation-worker.js';

export { AiServiceConfigurationError } from './config.js';
export type LiveProviderSelection = Extract<
  ModelProviderConfig,
  { kind: 'pi' }
>;

export interface DefaultAiServiceOptions {
  env?: AiServiceEnvironment;
  clock?: () => Date;
  providerFactory?: (selection: LiveProviderSelection) => Promise<ChatProvider>;
}

export async function createDefaultAiServiceDeps(
  options: DefaultAiServiceOptions = {},
): Promise<AiServiceDeps> {
  const env = options.env ?? process.env;
  const clock = options.clock ?? (() => new Date());
  const config = parseAiServiceConfig(env);
  const merchantGrants = readMerchantGrants(env);
  const authorizeMerchant = (userId: string, shopId: string) =>
    merchantGrants.some((grant) => grant.userId === userId && grant.shopId === shopId);
  const operational = {
    defaultMaxTurns: readPositiveInt(env, 'AI_DEFAULT_MAX_TURNS', 8),
    peakQps: readPositiveInt(env, 'AI_PEAK_QPS', 100),
    sessionHistoryLimit: readPositiveInt(env, 'AI_SESSION_HISTORY_LIMIT', 5),
    semanticRouting: readBoolean(env, 'AI_SEMANTIC_ROUTING', true),
    eventLeaseMs: readPositiveInt(env, 'AI_EVENT_LEASE_MS', 30_000),
    eventMaxAttempts: readPositiveInt(env, 'AI_EVENT_MAX_ATTEMPTS', 3),
    eventPrefetch: readPositiveInt(env, 'AI_EVENT_PREFETCH', 8),
    budgetReservationTtlMs: readPositiveInt(
      env,
      'AI_BUDGET_RESERVATION_TTL_MS',
      15 * 60 * 1_000,
    ),
    redisPort: readPositiveInt(env, 'REDIS_PORT_INTERNAL', 6379),
    allowInMemoryLedger: readBoolean(env, 'AI_ALLOW_IN_MEMORY_LEDGER', false),
    memoryConsolidationIntervalMs: readOptionalPositiveInt(
      env,
      'AI_MEMORY_CONSOLIDATION_INTERVAL_MS',
    ),
  };
  if (operational.sessionHistoryLimit > 20) {
    throw new AiServiceConfigurationError('AI_SESSION_HISTORY_LIMIT must be between 1 and 20');
  }
  const secret =
    optionalValue(env, 'INTERNAL_SERVICE_HMAC_SECRET') ??
    optionalValue(env, 'HMDP_INTERNAL_SECRET');
  if (
    secret === undefined &&
    (config.mode === 'live' || env['NODE_ENV'] === 'production')
  ) {
    throw new AiServiceConfigurationError(
      'Live and production modes require INTERNAL_SERVICE_HMAC_SECRET so requests can be authenticated against Java',
    );
  }
  const provider = await createConfiguredProvider(
    config.provider,
    options.providerFactory,
    config.memory.status !== 'disabled',
  );
  const providerName =
    config.provider.kind === 'deterministic'
      ? 'deterministic'
      : config.provider.provider;
  const route = { provider: providerName, model: config.provider.model };
  const ledgerHandle = createLedger(
    env,
    clock,
    operational.allowInMemoryLedger,
  );
  const budgetStore =
    ledgerHandle.postgres === undefined
      ? undefined
      : new PostgresBudgetStore({
          pool: ledgerHandle.postgres.pool,
          limits: config.budget,
          reservationTtlMs: operational.budgetReservationTtlMs,
          clock,
        });
  const budget = new BudgetGate({
    limits: config.budget,
    ...(budgetStore === undefined ? {} : { store: budgetStore }),
  });
  const gateway = new ModelGateway({
    providers: { [providerName]: provider },
    routing: {
      fast: route,
      balanced: route,
      reasoning: route,
      deterministic: route,
    },
    budget,
    ...(ledgerHandle.postgres === undefined
      ? {}
      : {
          usageLedgerFactory: (runId: string, usageScope: string) =>
            new UsageLedger({
              sink: {
                append: async (entry) => {
                  await ledgerHandle.postgres?.ledger.appendUsageSnapshot(
                    runId,
                    {
                      scope: usageScope,
                      turn: entry.turn,
                      provider: entry.provider,
                      model: entry.model,
                      cumulative: entry.cumulative,
                    },
                  );
                },
              },
              onSinkError: (error) => {
                console.error(
                  `Usage ledger persistence failed for ${runId}:${usageScope}`,
                  error,
                );
              },
            }),
        }),
    defaultMaxTurns: operational.defaultMaxTurns,
  });

  const imageAttachments = new ImageAttachmentLoader({
    uploadDirectory: optionalValue(env, 'AI_IMAGE_UPLOAD_DIRECTORY'),
    remoteHosts: optionalValue(env, 'AI_IMAGE_ALLOWED_HOSTS')?.split(','),
  });
  const vision = createSceneVision(imageAttachments, gateway, config.mode === 'self-check');

  const moderationGateway =
    config.mode === 'live'
      ? new ModelGateway({
          providers: { [providerName]: provider },
          routing: {
            fast: route,
            balanced: route,
            reasoning: route,
            deterministic: route,
          },
          budget,
          defaultMaxTurns: 1,
        })
      : undefined;

  const memory = createMemory(config.memory, ledgerHandle, clock);
  const memoryUserDirectory =
    ledgerHandle.postgres === undefined
      ? undefined
      : createPostgresMemoryUserDirectory(ledgerHandle.postgres.pool);
  const knowledgeStack = createKnowledgeStack({
    config: config.knowledge,
    ...(ledgerHandle.postgres === undefined
      ? {}
      : { postgres: ledgerHandle.postgres }),
    clock,
  });
  const knowledge = knowledgeStack?.adapter;
  const tools = new TypedToolRegistry();
  const javaBaseUrl =
    optionalValue(env, 'JAVA_SERVICE_BASE_URL') ?? 'http://127.0.0.1:8081';
  let bridge: JavaBridgeClient | undefined;
  let identityResolver: AiServiceDeps['identityResolver'];
  if (secret !== undefined) {
    bridge = new JavaBridgeClient({ baseUrl: javaBaseUrl, secret });
    tools.registerAll(createStandardJavaTools(bridge));
    tools.register(createQuickFindSearchTool(bridge));
    tools.register(
      createGrowthDailyCheckinTool({
        bridge,
        ...(memory === undefined ? {} : { memory }),
      }),
    );
    tools.registerAll(
      createSocialFeedDigestTools({
        bridge,
        clock: () => clock().getTime(),
      }),
    );
    tools.registerAll(createUgcReviewCopilotTools({ bridge, vision }));
    tools.registerAll(createMenuCopilotTools({
      bridge,
      vision,
      ...(memory === undefined ? {} : { memory }),
    }));
    const merchant = {
      bridge,
      ...(knowledge === undefined ? {} : { knowledge }),
      authorizeMerchant,
      clock,
    };
    tools.registerAll(createMerchantOpsWorkbenchTools(merchant));
    tools.registerAll(createMerchantReplyTools(merchant));
    tools.register(createMerchantRetroTool(merchant));
    const diningReadDeps = {
      bridge,
      ...(knowledge === undefined ? {} : { knowledge }),
      ...(memory === undefined ? {} : { memory }),
      clock,
    };
    tools.register(createDiningMysteryBoxTool(diningReadDeps));
    tools.register(createDiningItineraryTool(diningReadDeps));
    tools.registerAll(
      createDiningSmartPlanTools({
        bridge,
        ...(knowledge === undefined ? {} : { knowledge }),
        ...(memory === undefined ? {} : { memory }),
        clock,
      }),
    );
    tools.registerAll(
      createSeckillGuardedBuyTools({
        bridge,
        ...(knowledge === undefined ? {} : { knowledge }),
        clock,
      }),
    );
    tools.registerAll(
      createSupportTroubleshootTools({
        bridge,
        ...(knowledge === undefined ? {} : { knowledge }),
        resolveSelfIdentifier: createJavaSelfIdentifierResolver(bridge),
        clock,
      }),
    );

    tools.registerAll(createOrderActionTools(bridge, clock));
    tools.register(createOrderActionReconcileTool(bridge));

    const baseResolver = new JavaUserIdentityResolver(bridge);
    identityResolver =
      memoryUserDirectory === undefined
        ? baseResolver
        : {
            async resolve(context) {
              const identity = await baseResolver.resolve(context);
              if (identity !== null && identity !== undefined) {
                await memoryUserDirectory
                  .record(identity.userId)
                  .catch((error: unknown) => {
                    console.error('Memory user directory update failed', error);
                  });
              }
              return identity;
            },
          };
  }

  const policy = new PolicyGuard({ tools: tools.policies() });
  const scenes = new SceneRegistry();
  const registerScene = <T>(scene: SceneManifest<T>) =>
    scenes.register(
      config.mode === 'self-check'
        ? { ...scene, routing: { ...scene.routing, estimatedCostUsd: 0 } }
        : scene,
    );
  if (tools.has('shop_detail')) {
    registerScene(createKernelSelfCheckScene());
  }
  registerScene(createKernelEventSelfCheckScene());
  if (tools.has('lbs_quick_find_search')) {
    registerScene(createLbsQuickFindScene());
  }
  if (tools.has('growth_daily_checkin')) {
    registerScene(createGrowthDailyCheckinScene());
  }
  if (tools.has('social_feed_digest')) {
    registerScene(createSocialFeedDigestScene());
  }
  if (tools.has('ugc_review_context')) {
    registerScene(createUgcReviewCopilotScene());
  }
  if (tools.has(MENU_PLAN_TOOL)) {
    registerScene(createMenuCopilotScene());
  }
  if (tools.has(MYSTERY_BOX_TOOL)) registerScene(createDiningMysteryBoxScene());
  if (tools.has(ITINERARY_TOOL)) registerScene(createDiningItineraryScene());
  if (tools.has('dining_smart_plan_constraints')) {
    registerScene(createDiningSmartPlanScene());
  }
  if (tools.has('seckill_guarded_precheck')) {
    registerScene(createSeckillGuardedBuyScene());
  }
  if (tools.has('merchant_review_evidence')) {
    registerScene(createMerchantOpsWorkbenchScene({ selfCheck: config.mode === 'self-check', authorizeMerchant }));
    registerScene(createMerchantReplyScene({ authorizeMerchant }));
    registerScene(createMerchantRetroScene({ authorizeMerchant }));
  }
  if (tools.has('support_order_diagnosis')) {
    registerScene(createSupportTroubleshootScene());
  }
  if (tools.has('voucher_order_action_precheck')) {
    registerScene(createOrderActionScene('refund'));
    registerScene(createOrderActionScene('redeem'));
    registerScene(createOrderActionReconcileScene());
  }
  const ugc = (() => {
    if (bridge === undefined || knowledgeStack === undefined) return undefined;
    if (ledgerHandle.postgres === undefined && config.mode !== 'self-check') {
      return undefined;
    }
    if (
      knowledgeStack.durability === 'ephemeral' &&
      config.mode !== 'self-check'
    ) {
      return undefined;
    }
    const effects =
      ledgerHandle.postgres === undefined
        ? new InMemoryUgcEffectJournal()
        : new PostgresUgcEffectJournal(ledgerHandle.postgres.pool);
    return createUgcGovernanceWiring({
      bridge,
      knowledge: knowledgeStack,
      effects,
      classifier: createModerationClassifier({
        mode: config.mode,
        ...(moderationGateway === undefined
          ? {}
          : { gateway: moderationGateway }),
        model: config.provider.model,
      }),
      clock,
      allowEphemeralBackends:
        config.mode === 'self-check' &&
        (ledgerHandle.postgres === undefined ||
          knowledgeStack.durability === 'ephemeral'),
      logger: console,
    });
  })();
  if (ugc !== undefined) {
    registerScene(createUgcAsyncGovernanceScene());
  }
  const degradation = new PeakDegradationController({
    config: {
      triggerQps: operational.peakQps,
      fallbackStrategy: 'fast_tool_route',
    },
    clock: () => clock().getTime(),
  });
  const observer = createObserver(config.observability, env);
  const ledgerConnectionString = readLedgerConnectionString(env);
  const eventStore =
    ledgerConnectionString === undefined
      ? undefined
      : new PostgresEventDedupStore({
          connectionString: ledgerConnectionString,
          leaseMs: operational.eventLeaseMs,
        });
  const fallbackEventHandler: AsyncEventHandler = async (event) => {
    if (ledgerHandle.postgres === undefined) return;
    await ledgerHandle.postgres.pool.query(
      `INSERT INTO ai_event_effects (event_id, event_type)
       VALUES ($1::uuid, $2)
       ON CONFLICT (event_id) DO NOTHING`,
      [event.eventId, event.eventType],
    );
  };
  const asyncPipeline = new AsyncEventPipeline({
    dedupStore: eventStore ?? new InMemoryEventDedupStore(),
    handler:
      ugc === undefined
        ? fallbackEventHandler
        : createDomainEventHandlerMultiplexer({
            ugcHandler: ugc.handler,
            fallbackHandler: fallbackEventHandler,
          }),
    maxAttempts: operational.eventMaxAttempts,
    claimHeartbeatMs: Math.max(1, Math.floor(operational.eventLeaseMs / 3)),
    retryDelayMs: (attempt) =>
      Math.min(100 * Math.pow(2, Math.max(0, attempt - 1)), 5_000),
  });
  const runtime = new AiRuntime({
    ledger: ledgerHandle.ledger,
    scenes,
    tools,
    policy,
    gateway,
    degradation,
    sessionHistoryLimit: operational.sessionHistoryLimit,
    ...(operational.semanticRouting ? {
      semanticFallbackSceneIds: ['lbs.quick_find', 'dining.smart_plan', 'dining.mystery_box', 'dining.itinerary_plan', 'social.feed_digest', 'support.troubleshoot'],
      ...(config.provider.kind === 'deterministic' ? { semanticClassificationCostUsd: 0 } : {}),
    } : {}),
    ...(tools.has('lbs_quick_find_search') ? { fallbackSceneId: 'lbs.quick_find' } : {}),
    ...(memory === undefined ? {} : { memory }),
    ...(knowledge === undefined ? {} : { knowledge }),
    ...(observer === undefined ? {} : { observer }),
    asyncPipeline,
    clock,
  });
  const domainEventProcessor = createDomainEventProcessor(runtime, scenes);
  const processEvent = async (
    input: unknown,
    signal?: AbortSignal,
  ): Promise<AsyncProcessResult> => {
    if (memoryUserDirectory !== undefined) {
      for (const userId of eventIdentityUserIds(input)) {
        await memoryUserDirectory.record(userId).catch((error: unknown) => {
          console.error('Memory user directory update failed', error);
        });
      }
    }
    return domainEventProcessor(input, signal);
  };
  const eventWorker =
    eventStore === undefined
      ? undefined
      : new RabbitEventWorker({
          url:
            optionalValue(env, 'RABBITMQ_URL') ??
            'amqp://dianping:dianping-dev@127.0.0.1:5672/%2F',
          processEvent,
          prefetch: operational.eventPrefetch,
        });
  const version = optionalValue(env, 'AI_SERVICE_VERSION') ?? '0.0.0';
  const adminToken = optionalValue(env, 'AI_ADMIN_TOKEN');
  const replayStore =
    ledgerHandle.postgres === undefined
      ? config.mode === 'self-check'
        ? new InMemoryReplayEventStore()
        : undefined
      : createPostgresReplayEventStore(ledgerHandle.postgres.pool);
  const adminReplayHandler =
    replayStore === undefined
      ? undefined
      : createIssue12AdminReplayHandler({
          adminToken,
          service: createSingleEventReplayService({
            store: replayStore,
            processEvent,
          }),
        });
  const memoryPort =
    memory === undefined
      ? undefined
      : createMem0ConsolidationPort({
          adapter: memory,
          durability:
            ledgerHandle.postgres === undefined ? 'ephemeral' : 'durable',
        });
  const memoryConsolidationWorker =
    memoryPort === undefined ||
    (ledgerHandle.postgres === undefined && config.mode !== 'self-check')
      ? undefined
      : createMemoryConsolidationWorker({
          memory: memoryPort,
          directory:
            memoryUserDirectory ?? createEmptyMemoryConsolidationDirectory(),
          ...(operational.memoryConsolidationIntervalMs === undefined
            ? {}
            : { intervalMs: operational.memoryConsolidationIntervalMs }),
          allowEphemeralBackends:
            ledgerHandle.postgres === undefined && config.mode === 'self-check',
          logger: console,
        });
  const memoryConsolidationHandler =
    memoryConsolidationWorker === undefined
      ? undefined
      : createMemoryConsolidationAdminHandler({
          adminToken,
          worker: memoryConsolidationWorker,
        });
  const healthCheck =
    bridge === undefined || ledgerHandle.checkHealth === undefined
      ? undefined
      : createAiDependencyHealthCheck({
          postgresCheck: ledgerHandle.checkHealth,
          javaBridge: bridge,
          redisHost: optionalValue(env, 'REDIS_HOST') ?? '127.0.0.1',
          redisPort: operational.redisPort,
          rabbitManagementUrl:
            optionalValue(env, 'RABBITMQ_MANAGEMENT_URL') ??
            'http://127.0.0.1:15672',
          rabbitUser: optionalValue(env, 'RABBITMQ_DEFAULT_USER') ?? 'dianping',
          rabbitPassword:
            optionalValue(env, 'RABBITMQ_DEFAULT_PASS') ?? 'dianping-dev',
          ...(eventWorker === undefined
            ? {}
            : {
                rabbitConsumerCheck: () => {
                  if (!eventWorker.status().running) {
                    throw new Error('RabbitMQ event consumer is offline');
                  }
                },
              }),
          clock: () => clock().getTime(),
        });
  const configuration: AiServiceConfigurationSummary = {
    ...config.summary,
    budget: {
      ...config.summary.budget,
      backend: budgetStore === undefined ? 'memory' : 'postgres',
    },
    usageSink:
      ledgerHandle.postgres === undefined
        ? { status: 'disabled', reason: 'in_memory_ledger' }
        : { status: 'enabled', backend: 'postgres' },
  };
  let budgetReconcileTimer: ReturnType<typeof setInterval> | undefined;

  return {
    runtime,
    scenes,
    tools,
    degradation,
    mode: config.mode === 'self-check' ? 'deterministic' : 'live',
    configuration,
    serviceName: '@dianping/ai-service',
    version,
    now: clock,
    ...(merchantGrants.length === 0 ? {} : {
      authorizedMerchantShopIds: (userId: string) =>
        [...new Set(merchantGrants.filter((g) => g.userId === userId).map((g) => g.shopId))],
    }),
    ...(identityResolver === undefined ? {} : { identityResolver }),
    ...(healthCheck === undefined ? {} : { healthCheck }),
    imageAttachments,
    ...(memory === undefined ? {} : { memoryManagement: memory }),
    ...(tools.list().length === 0
      ? {}
      : {
          mcpRequestHandler: createUserScopedMcpRequestHandler({
            tools,
            policy,
            version,
          }),
        }),
    ...(adminToken === undefined ? {} : { adminToken }),
    ...(adminReplayHandler === undefined ? {} : { adminReplayHandler }),
    ...(memoryConsolidationHandler === undefined
      ? {}
      : { memoryConsolidationHandler }),
    start: async () => {
      await ledgerHandle.postgres?.initialize();
      await budgetStore?.initialize();
      await initializeDomainEventEffects(ledgerHandle.postgres);
      if (ugc !== undefined && ledgerHandle.postgres !== undefined) {
        await initializeIssue12Schema(ledgerHandle.postgres.pool);
      }
      await knowledgeStack?.initialize();
      if (
        config.mode === 'live' &&
        config.knowledge.status === 'enabled' &&
        config.knowledge.backend === 'local' &&
        knowledgeStack !== undefined &&
        bridge !== undefined
      ) {
        const bootstrap = await bootstrapLocalShopKnowledge({
          bridge,
          adapter: knowledgeStack.adapter,
          reader: knowledgeStack.reader,
          clock,
        });
        console.info('Local shop knowledge bootstrap', bootstrap);
      }
      await memoryUserDirectory?.initialize();
      await budget.reconcile();
      await runtime.recoverOrphanedRuns();
      await eventStore?.initialize();
      await eventWorker?.start();
      if (operational.memoryConsolidationIntervalMs !== undefined) {
        memoryConsolidationWorker?.start();
      }
      if (budgetStore !== undefined && budgetReconcileTimer === undefined) {
        budgetReconcileTimer = setInterval(() => {
          void budget.reconcile().catch((error: unknown) => {
            console.error('Budget reconciliation failed', error);
          });
        }, 30_000);
        budgetReconcileTimer.unref?.();
      }
    },
    close: async () => {
      if (budgetReconcileTimer !== undefined) {
        clearInterval(budgetReconcileTimer);
        budgetReconcileTimer = undefined;
      }
      await memoryConsolidationWorker?.close();
      await eventWorker?.close();
      await eventStore?.close();
      await observer?.shutdown();
      await ledgerHandle.close();
    },
  };
}

interface LedgerHandle {
  ledger: RuntimeLedger;
  postgres?: PostgresLedgerHandle;
  checkHealth?: () => Promise<void>;
  close: () => Promise<void>;
}

async function createConfiguredProvider(
  selection: ModelProviderConfig,
  factory:
    ((selection: LiveProviderSelection) => Promise<ChatProvider>) | undefined,
  diningStageMemory: boolean,
): Promise<ChatProvider> {
  if (selection.kind === 'deterministic') {
    return createSelfCheckChatProvider({ diningStageMemory });
  }
  const create =
    factory ??
    ((live: LiveProviderSelection) =>
      createPiAiProvider({
        provider: live.provider,
        modelId: live.model,
      }));
  return create(selection);
}

function createLedger(
  env: AiServiceEnvironment,
  clock: () => Date,
  allowInMemoryLedger: boolean,
): LedgerHandle {
  const connectionString = readLedgerConnectionString(env);
  if (connectionString !== undefined) {
    const postgres = createPostgresLedger({
      connectionString,
      now: () => clock().getTime(),
    });
    return {
      ledger: postgres.ledger,
      postgres,
      checkHealth: postgres.checkHealth,
      close: postgres.close,
    };
  }

  if (allowInMemoryLedger && env['NODE_ENV'] !== 'production') {
    return {
      ledger: new InMemoryRuntimeLedger({ now: () => clock().getTime() }),
      close: async () => {},
    };
  }

  throw new AiServiceConfigurationError(
    'A durable AI run ledger requires AI_LEDGER_DATABASE_URL (or AI_RUN_LEDGER_DATABASE_URL/DATABASE_URL); set AI_ALLOW_IN_MEMORY_LEDGER=true only for explicit test/dev runs',
  );
}

function createMemory(
  config: ReturnType<typeof parseAiServiceConfig>['memory'],
  ledgerHandle: LedgerHandle,
  clock: () => Date,
): Mem0Adapter | undefined {
  if (config.status === 'disabled') return undefined;
  const store =
    ledgerHandle.postgres === undefined
      ? undefined
      : new PostgresMemoryStagingStore(ledgerHandle.postgres.pool);
  return new Mem0Adapter({
    ...(store === undefined ? {} : { store }),
    ...(config.backend === 'remote'
      ? { mem0: { apiUrl: config.baseUrl, apiKey: config.apiKey } }
      : {}),
    clock: { now: clock },
  });
}

function createObserver(
  config: ReturnType<typeof parseAiServiceConfig>['observability'],
  env: AiServiceEnvironment,
): LangfuseObserver | undefined {
  if (config.status === 'disabled') return undefined;
  return new LangfuseObserver({
    exporter: new LangfuseTraceExporter({
      enabled: true,
      publicKey: config.publicKey,
      secretKey: config.secretKey,
      ...(config.baseUrl === undefined ? {} : { baseUrl: config.baseUrl }),
      env,
    }),
  });
}

async function initializeDomainEventEffects(
  postgres: PostgresLedgerHandle | undefined,
): Promise<void> {
  if (postgres === undefined) return;
  await postgres.pool.query(`
    CREATE TABLE IF NOT EXISTS ai_event_effects (
      event_id uuid PRIMARY KEY,
      event_type varchar(128) NOT NULL,
      handled_at timestamptz NOT NULL DEFAULT now()
    )
  `);
}

function readBoolean(
  env: AiServiceEnvironment,
  name: string,
  fallback: boolean,
): boolean {
  const value = optionalValue(env, name)?.toLowerCase();
  if (value === undefined) return fallback;
  if (value === 'true' || value === '1' || value === 'yes') return true;
  if (value === 'false' || value === '0' || value === 'no') return false;
  throw new AiServiceConfigurationError(
    `${name} must be true, false, 1, 0, yes, or no`,
  );
}

function readPositiveInt(
  env: AiServiceEnvironment,
  name: string,
  fallback: number,
): number {
  const value = optionalValue(env, name);
  if (value === undefined) return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new AiServiceConfigurationError(`${name} must be a positive integer`);
  }
  return parsed;
}

function readOptionalPositiveInt(
  env: AiServiceEnvironment,
  name: string,
): number | undefined {
  const value = optionalValue(env, name);
  if (value === undefined) return undefined;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new AiServiceConfigurationError(`${name} must be a positive integer`);
  }
  return parsed;
}

function optionalValue(
  env: AiServiceEnvironment,
  name: string,
): string | undefined {
  const value = env[name]?.trim();
  return value === undefined || value === '' ? undefined : value;
}

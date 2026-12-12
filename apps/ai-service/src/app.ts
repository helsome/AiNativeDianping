import { MENU_SCENE_ID, menuRequestSchema } from './scenes/menu-order-copilot/menu.js';

import { createHash, timingSafeEqual } from 'node:crypto';

import {
  actionProposalSchema,
  aiRunRequestSchema,
  javaIdSchema,
  uuidSchema,
  type AiRunRequest,
  type AiStreamEvent,
} from '@dianping/contracts';
import { Hono, type Context } from 'hono';
import { z } from 'zod';

import {
  AiRuntime,
  ImageAttachmentLoader,
  PeakDegradationController,
  SceneRegistry,
  TypedToolRegistry,
  hashUserScope,
  type ActionProposalRecord,
  type HitlDecisionResult,
} from '@dianping/ai-core';

import type { AiServiceConfigurationSummary } from './config.js';
import type { AiDependencyHealthCheck } from './health.js';
import {
  registerMemoryManagementRoutes,
  type MemoryManagement,
} from './memory-management.js';

export interface AiRequestIdentity {
  userId: string;
  /**
   * Normalized Java login token (without a `Bearer ` prefix). Java looks up
   * `login:token:<token>`, so this value is what tools and HITL must forward.
   */
  authToken: string;
}

/**
 * Authenticates the incoming request. Implementations must verify a bearer
 * credential against Java (`GET /user/me`) or a separately signed gateway
 * principal; a client-supplied user id header is never sufficient.
 */
export interface AiIdentityResolver {
  resolve(
    context: Context,
  ):
    | Promise<AiRequestIdentity | null | undefined>
    | AiRequestIdentity
    | null
    | undefined;
}

export interface OpsHandlerResponse {
  status: number;
  body: Record<string, unknown>;
}

export interface AiServiceDeps {
  runtime: AiRuntime;
  imageAttachments?: ImageAttachmentLoader;
  scenes: SceneRegistry;
  tools: TypedToolRegistry;
  degradation?: PeakDegradationController;
  serviceName?: string;
  version?: string;
  mode?: 'deterministic' | 'live';
  /** Sanitized startup configuration. Never contains credentials or tokens. */
  configuration?: AiServiceConfigurationSummary;
  now?: () => Date;
  /** Required for user-scoped routes; missing resolver fails closed. */
  identityResolver?: AiIdentityResolver;
  authorizedMerchantShopIds?: (userId: string) => readonly string[];
  /** Bearer token required for global degradation mutations. */
  adminToken?: string;
  /** Live readiness across PostgreSQL, Redis, RabbitMQ, and Java Bridge. */
  healthCheck?: AiDependencyHealthCheck;
  /** Handles one authenticated, stateless MCP-over-HTTP request. */
  mcpRequestHandler?: (
    request: Request,
    identity: AiRequestIdentity,
  ) => Promise<Response>;
  /** Admin-gated replay of one dead-lettered broker event. */
  adminReplayHandler?: (
    authorization: string | undefined,
    eventId: string,
  ) => Promise<OpsHandlerResponse>;
  memoryManagement?: MemoryManagement;
  /** Admin-gated manual Mem0 consolidation trigger. */
  memoryConsolidationHandler?: (
    authorization: string | undefined,
  ) => Promise<OpsHandlerResponse>;
  /** Starts lifecycle-owned consumers after dependency construction. */
  start?: () => Promise<void>;
  /** Releases lifecycle-owned resources such as consumers and database pools. */
  close?: () => Promise<void>;
}

const ASSERTED_IDENTITY_HEADER = 'x-dianping-user-id';
const publicProposalSchema = actionProposalSchema.strip();
function publicProposal(proposal: ActionProposalRecord) {
  return publicProposalSchema.parse({
    ...proposal,
    failureReason: proposal.failureReason ?? undefined,
    expiresAt: proposal.expiresAt ?? undefined,
  });
}

const decisionSchema = z
  .object({
    decision: z.enum(['approve', 'reject']),
    leaseOwner: z.string().min(1).max(255).optional(),
    userId: javaIdSchema.optional(),
  })
  .strict();

const degradationActionSchema = z
  .object({
    action: z.enum(['start_drill', 'stop_drill']),
    durationMs: z.number().int().positive().max(86_400_000).optional(),
  })
  .strict();

const SSE_HEADERS: Readonly<Record<string, string>> = {
  'content-type': 'text/event-stream; charset=utf-8',
  'cache-control': 'no-cache, no-transform',
  connection: 'keep-alive',
  'x-accel-buffering': 'no',
};

export function createAiServiceApp(deps: AiServiceDeps): Hono {
  const app = new Hono();
  const serviceName = deps.serviceName ?? '@dianping/ai-service';
  const version = deps.version ?? '0.0.0';
  const mode = deps.mode ?? 'deterministic';
  const now = deps.now ?? (() => new Date());
  const startedAt = now().toISOString();
  const imageAttachments = deps.imageAttachments ?? new ImageAttachmentLoader();

  const health = async (c: Context) => {
    const dependencyHealth = await deps.healthCheck?.();
    const status = dependencyHealth?.status ?? 'ok';
    return c.json(
      {
        status,
        service: serviceName,
        version,
        mode,
        startedAt,
        scenes: deps.scenes.size,
        degradation: deps.degradation?.snapshot() ?? { enabled: false },
        ...(deps.configuration === undefined
          ? {}
          : { configuration: deps.configuration }),
        ...(dependencyHealth === undefined
          ? {}
          : { dependencies: dependencyHealth.dependencies }),
      },
      status === 'ok' ? 200 : 503,
    );
  };

  app.get('/health', health);
  app.get('/healthz', health);
  app.get('/api/v1/ai/health', health);
  registerMemoryManagementRoutes(app, {
    memory: deps.memoryManagement,
    authenticate: async (context) => (await requireIdentity(context, deps)).userId,
    errorResponse,
  });

  app.get('/api/v1/ai/merchant/shop-ids', async (c) => {
    try {
      const { userId } = await requireIdentity(c, deps);
      c.header('cache-control', 'private, no-store');
      if (!deps.authorizedMerchantShopIds) {
        return c.json({
          error: { code: 'merchant_grants_unconfigured', message: '服务端尚未配置商家门店授权。' },
        }, 503);
      }
      return c.json({ shopIds: deps.authorizedMerchantShopIds(userId) });
    } catch (error) {
      return errorResponse(error);
    }
  });

  app.get('/api/v1/ai/scenes', (c) => {
    return c.json({
      scenes: deps.scenes
        .summaries()
        .filter((scene) => scene.strategy !== 'async_event_pipeline'),
    });
  });

  app.post('/api/v1/ai/runs', async (c) => {
    try {
      const identity = await requireIdentity(c, deps);
      const runId = c.req.query('runId');
      const cursor =
        c.req.header('last-event-id') ??
        c.req.query('lastEventId') ??
        undefined;
      if (runId !== undefined) {
        return await replayResponse(deps, c, runId, cursor, identity.userId);
      }
      if (cursor !== undefined) {
        throw new RequestValidationError(
          'Last-Event-ID replay requires a runId query parameter',
        );
      }

      const body = await readJson(c);
      const parsed = aiRunRequestSchema.safeParse(body);
      if (!parsed.success) {
        return validationResponse(parsed.error.issues);
      }
      const request: AiRunRequest = parsed.data;
      if (
        request.sceneId !== undefined &&
        deps.scenes.get(request.sceneId).strategy === 'async_event_pipeline'
      ) {
        throw new BrokerOnlySceneError(request.sceneId);
      }
      if (request.userId !== identity.userId) {
        throw new AiServiceAuthError(
          'identity_mismatch',
          'Request body userId does not match the authenticated identity',
          403,
        );
      }
      if (request.metadata?.['imageAttachments'] !== undefined) {
        imageAttachments.validate(request.metadata['imageAttachments']);
      }
      if (request.sceneId === MENU_SCENE_ID) {
        const menu = menuRequestSchema.safeParse(request.metadata);
        if (!menu.success) return validationResponse(menu.error.issues);
      }
      const started = await deps.runtime.startRun(request, {
        authToken: identity.authToken,
      });
      return sseResponse(started.events, {
        ...SSE_HEADERS,
        'x-run-id': started.runId,
      });
    } catch (error) {
      return errorResponse(error);
    }
  });

  app.get('/api/v1/ai/runs/:runId/events', async (c) => {
    try {
      const identity = await requireIdentity(c, deps);
      const runId = c.req.param('runId');
      await assertRunOwner(deps, runId, identity.userId);
      const cursor =
        c.req.header('last-event-id') ??
        c.req.query('lastEventId') ??
        undefined;
      const follow = c.req.query('follow') !== '0';
      const events = await deps.runtime.eventStream(runId, cursor, {
        follow,
      });
      return sseResponse(events, SSE_HEADERS);
    } catch (error) {
      return errorResponse(error);
    }
  });

  app.get('/api/v1/ai/runs/:runId', async (c) => {
    try {
      const identity = await requireIdentity(c, deps);
      const runId = c.req.param('runId');
      await assertRunOwner(deps, runId, identity.userId);
      const [run, proposals] = await Promise.all([
        deps.runtime.getRun(runId),
        deps.runtime.listProposals(runId),
      ]);
      return c.json({ run, proposals: proposals.map(publicProposal) });
    } catch (error) {
      return errorResponse(error);
    }
  });

  app.post('/api/v1/ai/runs/:runId/resume', async (c) => {
    try {
      const identity = await requireIdentity(c, deps);
      const runId = c.req.param('runId');
      await assertRunOwner(deps, runId, identity.userId);
      const run = await deps.runtime.resumeRun(runId, {
        authToken: identity.authToken,
      });
      return c.json({ run });
    } catch (error) {
      return errorResponse(error);
    }
  });

  app.get('/api/v1/ai/runs/:runId/xray', async (c) => {
    try {
      const identity = await requireIdentity(c, deps);
      const runId = c.req.param('runId');
      await assertRunOwner(deps, runId, identity.userId);
      return c.json(await deps.runtime.getXRay(runId));
    } catch (error) {
      return errorResponse(error);
    }
  });

  app.get('/api/v1/ai/runs/:runId/proposals', async (c) => {
    try {
      const identity = await requireIdentity(c, deps);
      const runId = c.req.param('runId');
      await assertRunOwner(deps, runId, identity.userId);
      const proposals = await deps.runtime.listProposals(runId);
      return c.json({ proposals: proposals.map(publicProposal) });
    } catch (error) {
      return errorResponse(error);
    }
  });

  app.post('/api/v1/ai/proposals/:proposalId/decision', async (c) => {
    try {
      const identity = await requireIdentity(c, deps);
      const proposalId = c.req.param('proposalId');
      const proposal = await deps.runtime.getProposal(proposalId);
      await assertRunOwner(deps, proposal.runId, identity.userId);
      const body = await readJson(c);
      const parsed = decisionSchema.safeParse(body);
      if (!parsed.success) {
        return validationResponse(parsed.error.issues);
      }
      if (
        parsed.data.userId !== undefined &&
        parsed.data.userId !== identity.userId
      ) {
        throw new AiServiceAuthError(
          'identity_mismatch',
          'Request body userId does not match the authenticated identity',
          403,
        );
      }
      const result: HitlDecisionResult = await deps.runtime.decideProposal({
        proposalId,
        decision: parsed.data.decision,
        ...(parsed.data.leaseOwner === undefined
          ? {}
          : { leaseOwner: parsed.data.leaseOwner }),
        authToken: identity.authToken,
      });
      return c.json(result);
    } catch (error) {
      return errorResponse(error);
    }
  });

  const degradationStatus = (c: Context) => {
    return c.json(deps.degradation?.snapshot() ?? { enabled: false });
  };
  const mutateDegradation = async (c: Context) => {
    try {
      requireAdmin(c, deps.adminToken);
      if (deps.degradation === undefined) {
        return jsonResponse(
          { error: { code: 'degradation_disabled', message: 'No controller' } },
          503,
        );
      }
      const body = await readJson(c);
      const parsed = degradationActionSchema.safeParse(body);
      if (!parsed.success) {
        return validationResponse(parsed.error.issues);
      }
      if (parsed.data.action === 'start_drill') {
        deps.degradation.startDrill(parsed.data.durationMs);
      } else {
        deps.degradation.stopDrill();
      }
      return c.json(deps.degradation.snapshot());
    } catch (error) {
      return errorResponse(error);
    }
  };
  app.get('/api/v1/ai/degradation', degradationStatus);
  app.get('/api/v1/ai/ops/degradation', degradationStatus);
  app.post('/api/v1/ai/degradation', mutateDegradation);
  app.post('/api/v1/ai/ops/degradation', mutateDegradation);

  app.post('/api/v1/ai/ops/events/:eventId/replay', async (c) => {
    try {
      if (deps.adminReplayHandler === undefined) {
        return jsonResponse(
          {
            error: {
              code: 'ops_unavailable',
              message: 'Event replay is not configured',
            },
          },
          503,
        );
      }
      const result = await deps.adminReplayHandler(
        c.req.header('authorization'),
        c.req.param('eventId'),
      );
      return jsonResponse(result.body, result.status);
    } catch (error) {
      return errorResponse(error);
    }
  });

  app.post('/api/v1/ai/ops/memory-consolidation', async (c) => {
    try {
      if (deps.memoryConsolidationHandler === undefined) {
        return jsonResponse(
          {
            error: {
              code: 'ops_unavailable',
              message: 'Memory consolidation is not configured',
            },
          },
          503,
        );
      }
      const result = await deps.memoryConsolidationHandler(
        c.req.header('authorization'),
      );
      return jsonResponse(result.body, result.status);
    } catch (error) {
      return errorResponse(error);
    }
  });

  app.all('/mcp', async (c) => {
    try {
      const identity = await requireIdentity(c, deps);
      if (deps.mcpRequestHandler === undefined) {
        return jsonResponse(
          {
            error: {
              code: 'mcp_disabled',
              message: 'MCP server is unavailable',
            },
          },
          503,
        );
      }
      return await deps.mcpRequestHandler(c.req.raw, identity);
    } catch (error) {
      return errorResponse(error);
    }
  });

  app.notFound((c) => {
    return c.json(
      { error: { code: 'not_found', message: 'Route not found' } },
      404,
    );
  });

  return app;
}

async function replayResponse(
  deps: AiServiceDeps,
  context: Context,
  runId: string,
  cursor: string | undefined,
  userId: string,
): Promise<Response> {
  if (!uuidSchema.safeParse(runId).success) {
    throw new RequestValidationError('runId must be a UUID');
  }
  if (cursor !== undefined && !uuidSchema.safeParse(cursor).success) {
    throw new RequestValidationError('Last-Event-ID must be a UUID');
  }
  await assertRunOwner(deps, runId, userId);
  const follow = context.req.query('follow') !== '0';
  const events = await deps.runtime.eventStream(runId, cursor, { follow });
  return sseResponse(events, SSE_HEADERS);
}

export class AiServiceAuthError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = 'AiServiceAuthError';
  }
}

async function requireIdentity(
  context: Context,
  deps: AiServiceDeps,
): Promise<AiRequestIdentity> {
  const resolver = deps.identityResolver;
  if (resolver === undefined) {
    throw new AiServiceAuthError(
      'identity_auth_unconfigured',
      'User-scoped routes require an authenticated identity resolver',
      503,
    );
  }
  const identity = await resolver.resolve(context);
  if (identity === undefined || identity === null) {
    throw new AiServiceAuthError(
      'unauthenticated',
      'A valid bearer credential is required',
      401,
    );
  }
  const parsed = javaIdSchema.safeParse(identity.userId);
  if (!parsed.success) {
    throw new AiServiceAuthError(
      'unauthenticated',
      'Authenticated identity is not a valid Java user id',
      401,
    );
  }

  const asserted = context.req.header(ASSERTED_IDENTITY_HEADER)?.trim();
  if (asserted !== undefined && asserted !== '' && asserted !== parsed.data) {
    throw new AiServiceAuthError(
      'identity_mismatch',
      'Asserted identity header does not match the authenticated user',
      403,
    );
  }
  return { ...identity, userId: parsed.data };
}

async function assertRunOwner(
  deps: AiServiceDeps,
  runId: string,
  userId: string,
): Promise<void> {
  const run = await deps.runtime.getRun(runId);
  if (run.userScopeHash !== hashUserScope(userId)) {
    throw new AiServiceAuthError(
      'forbidden',
      'Run belongs to a different user scope',
      403,
    );
  }
}

function requireAdmin(context: Context, adminToken: string | undefined): void {
  if (adminToken === undefined || adminToken.trim() === '') {
    throw new AiServiceAuthError(
      'admin_auth_unconfigured',
      'Global degradation mutations require a configured admin token',
      503,
    );
  }
  const authorization = context.req.header('authorization');
  const presented = authorization?.startsWith('Bearer ')
    ? authorization.slice('Bearer '.length).trim()
    : undefined;
  if (presented === undefined || presented === '') {
    throw new AiServiceAuthError(
      'unauthenticated',
      'Missing admin bearer token',
      401,
    );
  }
  if (!constantTimeEqual(presented, adminToken)) {
    throw new AiServiceAuthError('forbidden', 'Invalid admin token', 403);
  }
}

function constantTimeEqual(left: string, right: string): boolean {
  const leftDigest = createHash('sha256').update(left, 'utf8').digest();
  const rightDigest = createHash('sha256').update(right, 'utf8').digest();
  return timingSafeEqual(leftDigest, rightDigest);
}

export class RequestValidationError extends Error {
  readonly code = 'request_invalid';
  readonly status = 400;
}

export class BrokerOnlySceneError extends Error {
  readonly code = 'broker_only_scene';
  readonly status = 403;

  constructor(sceneId: string) {
    super(
      `Scene ${sceneId} can only be started by the authenticated broker path`,
    );
  }
}

function sseResponse(
  events: AsyncIterable<AiStreamEvent>,
  headers: Readonly<Record<string, string>>,
): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      try {
        for await (const event of events) {
          controller.enqueue(encoder.encode(formatSse(event)));
        }
      } catch (error) {
        controller.enqueue(
          encoder.encode(
            `event: stream.error\ndata: ${JSON.stringify({
              code: 'stream_error',
              message: error instanceof Error ? error.message : String(error),
            })}\n\n`,
          ),
        );
      } finally {
        controller.close();
      }
    },
  });
  return new Response(stream, { status: 200, headers });
}

export function formatSse(event: AiStreamEvent): string {
  return [
    `id: ${event.eventId}`,
    `event: ${event.eventType}`,
    `data: ${JSON.stringify(event)}`,
    '',
    '',
  ].join('\n');
}

async function readJson(context: Context): Promise<unknown> {
  try {
    return await context.req.json();
  } catch {
    throw new RequestValidationError('Request body must be valid JSON');
  }
}

function validationResponse(
  issues: readonly { path: readonly PropertyKey[]; message: string }[],
): Response {
  return jsonResponse(
    {
      error: {
        code: 'request_invalid',
        message: 'Request body failed validation',
        issues: issues.map((issue) => ({
          path: issue.path.map(String).join('.'),
          message: issue.message,
        })),
      },
    },
    400,
  );
}

function errorResponse(error: unknown): Response {
  const status = statusOf(error);
  const code =
    typeof error === 'object' &&
    error !== null &&
    typeof (error as Record<string, unknown>).code === 'string'
      ? ((error as Record<string, unknown>).code as string)
      : 'internal_error';
  if (status >= 500) {
    console.error('[ai-service]', status, code, error);
    return jsonResponse(
      { error: { code, message: 'Internal server error' } },
      status,
    );
  }
  const message =
    error instanceof Error ? error.message : 'Request failed';
  return jsonResponse({ error: { code, message } }, status);
}

function statusOf(error: unknown): number {
  if (typeof error === 'object' && error !== null) {
    const status = (error as Record<string, unknown>).status;
    if (typeof status === 'number' && status >= 400 && status <= 599) {
      return status;
    }
  }
  return 500;
}

function jsonResponse(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}

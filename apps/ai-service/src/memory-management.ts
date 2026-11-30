import {
  MemoryNotFoundError,
  MemoryStateError,
  Mem0ProtocolError,
  type Mem0Adapter,
} from '@dianping/ai-core';
import { uuidSchema } from '@dianping/contracts';
import type { Context, Hono } from 'hono';

export type MemoryManagement = Pick<
  Mem0Adapter,
  'listUserMemories' | 'confirmUserMemory' | 'deleteUserMemory'
>;

interface MemoryManagementRoutes {
  memory: MemoryManagement | undefined;
  authenticate: (context: Context) => Promise<string>;
  errorResponse: (error: unknown) => Response;
}

export function registerMemoryManagementRoutes(
  app: Hono,
  deps: MemoryManagementRoutes,
): void {
  const route =
    (
      handler: (
        c: Context,
        memory: MemoryManagement,
        userId: string,
      ) => Promise<Response>,
    ) =>
    async (c: Context): Promise<Response> => {
      c.header('cache-control', 'no-store');
      try {
        const userId = await deps.authenticate(c);
        if (deps.memory === undefined) {
          return c.json(
            {
              error: {
                code: 'memory_unavailable',
                message: 'Memory management is unavailable',
              },
            },
            503,
          );
        }
        return await handler(c, deps.memory, userId);
      } catch (error) {
        if (error instanceof MemoryNotFoundError) {
          return c.json(
            {
              error: { code: 'memory_not_found', message: 'Memory not found' },
            },
            404,
          );
        }
        if (
          error instanceof MemoryStateError ||
          error instanceof Mem0ProtocolError
        ) {
          return c.json(
            {
              error: {
                code: 'memory_unavailable',
                message: 'Memory synchronization is unavailable',
              },
            },
            503,
          );
        }
        const response = deps.errorResponse(error);
        response.headers.set('cache-control', 'no-store');
        return response;
      }
    };

  const memoryId = (c: Context): string => {
    const parsed = uuidSchema.safeParse(c.req.param('memoryId'));
    if (!parsed.success) throw new MemoryNotFoundError('Memory not found');
    return parsed.data;
  };

  app.get(
    '/api/v1/ai/memories',
    route(async (c, memory, userId) => {
      return c.json({ memories: await memory.listUserMemories(userId) });
    }),
  );
  app.post(
    '/api/v1/ai/memories/:memoryId/confirm',
    route(async (c, memory, userId) => {
      return c.json({
        memory: await memory.confirmUserMemory(userId, memoryId(c)),
      });
    }),
  );
  app.delete(
    '/api/v1/ai/memories/:memoryId',
    route(async (c, memory, userId) => {
      await memory.deleteUserMemory(userId, memoryId(c));
      return c.body(null, 204);
    }),
  );
}

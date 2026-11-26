import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';

import type { Hono } from 'hono';

import { createAiServiceApp, type AiServiceDeps } from './app.js';
import { AiServiceConfigurationError } from './config.js';
import { createDefaultAiServiceDeps } from './deps.js';

export type NodeHandler = (
  request: IncomingMessage,
  response: ServerResponse,
) => Promise<void>;

export const DEFAULT_MAX_REQUEST_BODY_BYTES = 1_048_576;

export interface NodeHandlerOptions {
  maxRequestBodyBytes?: number;
}

export function createNodeHandler(
  app: Hono,
  options: NodeHandlerOptions = {},
): NodeHandler {
  const maxRequestBodyBytes =
    options.maxRequestBodyBytes ?? DEFAULT_MAX_REQUEST_BODY_BYTES;
  if (!Number.isInteger(maxRequestBodyBytes) || maxRequestBodyBytes < 1) {
    throw new RangeError('maxRequestBodyBytes must be a positive integer');
  }

  return async (request, response) => {
    try {
      const abort = new AbortController();
      response.on('close', () => abort.abort());
      const origin = `http://${request.headers.host ?? '127.0.0.1'}`;
      const url = new URL(request.url ?? '/', origin);
      const headers = new Headers();
      for (const [key, value] of Object.entries(request.headers)) {
        if (value === undefined) continue;
        headers.set(key, Array.isArray(value) ? value.join(', ') : value);
      }

      const method = request.method ?? 'GET';
      const body =
        method === 'GET' || method === 'HEAD'
          ? undefined
          : await readBody(request, maxRequestBodyBytes);
      const webResponse = await app.fetch(
        new Request(url, {
          method,
          headers,
          signal: abort.signal,
          ...(body === undefined ? {} : { body }),
        }),
      );

      response.statusCode = webResponse.status;
      webResponse.headers.forEach((value, key) => {
        response.setHeader(key, value);
      });
      if (webResponse.body === null || method === 'HEAD') {
        response.end();
        return;
      }
      Readable.fromWeb(
        webResponse.body as import('node:stream/web').ReadableStream<Uint8Array>,
      ).pipe(response);
    } catch (error) {
      if (response.headersSent) {
        response.end();
        return;
      }
      const payloadTooLarge = error instanceof RequestBodyTooLargeError;
      response.statusCode = payloadTooLarge ? 413 : 500;
      response.setHeader('content-type', 'application/json; charset=utf-8');
      response.end(
        JSON.stringify({
          error: {
            code: payloadTooLarge ? 'request_body_too_large' : 'internal_error',
            message: error instanceof Error ? error.message : 'Server error',
          },
        }),
      );
    }
  };
}

export interface StartAiServiceOptions {
  port?: number;
  host?: string;
  deps?: AiServiceDeps;
  maxRequestBodyBytes?: number;
}

export interface RunningAiService {
  server: Server;
  port: number;
  close(): Promise<void>;
}

export interface ShutdownSignalSource {
  on(signal: 'SIGTERM' | 'SIGINT', listener: () => void): unknown;
  off(signal: 'SIGTERM' | 'SIGINT', listener: () => void): unknown;
}

export interface ShutdownSignalHandlerOptions {
  signals?: ShutdownSignalSource;
  logger?: Pick<Console, 'error'>;
}

export function installShutdownSignalHandlers(
  running: Pick<RunningAiService, 'close'>,
  options: ShutdownSignalHandlerOptions = {},
): () => void {
  const signals = options.signals ?? process;
  const logger = options.logger ?? console;
  let removed = false;
  let closing: Promise<void> | undefined;

  const remove = (): void => {
    if (removed) return;
    removed = true;
    signals.off('SIGTERM', shutdown);
    signals.off('SIGINT', shutdown);
  };
  const shutdown = (): void => {
    if (closing !== undefined) return;
    closing = running.close();
    void closing.then(remove, (error: unknown) => {
      logger.error('ai-service graceful shutdown failed', error);
      remove();
    });
  };

  signals.on('SIGTERM', shutdown);
  signals.on('SIGINT', shutdown);
  return remove;
}

export async function startAiService(
  options: StartAiServiceOptions = {},
): Promise<RunningAiService> {
  const deps = options.deps ?? (await createDefaultAiServiceDeps());
  const app = createAiServiceApp(deps);
  const server = createServer(
    createNodeHandler(app, {
      ...(options.maxRequestBodyBytes === undefined
        ? {}
        : { maxRequestBodyBytes: options.maxRequestBodyBytes }),
    }),
  );
  const port = options.port ?? readServicePort();
  const host = options.host ?? '0.0.0.0';

  try {
    await deps.start?.();
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, host, () => {
        server.off('error', reject);
        resolve();
      });
    });
  } catch (error) {
    await deps.close?.();
    throw error;
  }

  const address = server.address();
  const boundPort =
    typeof address === 'object' && address !== null ? address.port : port;
  let closing: Promise<void> | undefined;
  return {
    server,
    port: boundPort,
    close: () => {
      closing ??= Promise.all([
        closeServer(server),
        deps.close?.() ?? Promise.resolve(),
      ]).then(() => undefined);
      return closing;
    },
  };
}

function closeServer(server: Server): Promise<void> {
  return new Promise((resolve, reject) => {
    server.close((error) => {
      if (error === undefined || error === null) resolve();
      else reject(error);
    });
  });
}

export class RequestBodyTooLargeError extends Error {
  constructor(maxBytes: number) {
    super(`Request body exceeds the ${maxBytes} byte limit`);
    this.name = 'RequestBodyTooLargeError';
  }
}

async function readBody(
  request: IncomingMessage,
  maxBytes: number,
): Promise<Uint8Array> {
  const declaredLength = Number(request.headers['content-length']);
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    request.resume();
    throw new RequestBodyTooLargeError(maxBytes);
  }

  const chunks: Buffer[] = [];
  let totalBytes = 0;
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    totalBytes += buffer.byteLength;
    if (totalBytes > maxBytes) {
      throw new RequestBodyTooLargeError(maxBytes);
    }
    chunks.push(buffer);
  }
  return Buffer.concat(chunks, totalBytes);
}

export function readServicePort(
  env: Readonly<Record<string, string | undefined>> = process.env,
): number {
  const value = env['AI_SERVICE_PORT']?.trim();
  if (value === undefined || value === '') return 8082;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0 || parsed > 65_535) {
    throw new AiServiceConfigurationError(
      'AI_SERVICE_PORT must be an integer between 1 and 65535',
    );
  }
  return parsed;
}

const entry = process.argv[1];
if (entry !== undefined && import.meta.url === pathToFileURL(entry).href) {
  const running = await startAiService();
  installShutdownSignalHandlers(running);
  process.stdout.write(
    `ai-service listening on http://0.0.0.0:${running.port}\n`,
  );
}

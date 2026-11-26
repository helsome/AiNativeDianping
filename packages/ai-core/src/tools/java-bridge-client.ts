import { createHmac, randomUUID } from 'node:crypto';

import { internalSignatureCanonicalPayload } from '@dianping/contracts';

export type JavaHttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export type JavaQueryValue = string | number | boolean | undefined;

export interface JavaBridgeRequest<T = unknown> {
  method: JavaHttpMethod;
  /**
   * Servlet request URI only. Query parameters travel in `query` because the
   * cross-language HMAC canonical string excludes the query string.
   */
  path: string;
  query?: Readonly<Record<string, JavaQueryValue>>;
  body?: unknown;
  userToken?: string;
  requestId?: string;
  idempotencyKey?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  parse?: (body: unknown) => T;
}

export interface JavaBridgeResponse<T = unknown> {
  status: number;
  requestId: string;
  body: T;
}

export interface JavaBridgeClientOptions {
  baseUrl: string;
  secret: string;
  fetchImpl?: typeof fetch;
  clock?: () => number;
  requestIdFactory?: () => string;
  timeoutMs?: number;
}

export class JavaBridgeConfigurationError extends Error {
  readonly code = 'java_bridge_configuration';
  readonly status = 500;
}

interface BridgeFailureContext {
  requestId: string;
  method: JavaHttpMethod;
  path: string;
}

export class JavaBridgeTransportError extends Error {
  readonly code = 'java_bridge_transport';
  readonly status = 502;
  readonly requestId: string;
  readonly method: JavaHttpMethod;
  readonly path: string;

  constructor(message: string, context: BridgeFailureContext) {
    super(message);
    this.name = 'JavaBridgeTransportError';
    this.requestId = context.requestId;
    this.method = context.method;
    this.path = context.path;
  }
}

interface JavaBridgeHttpErrorContext extends BridgeFailureContext {
  status: number;
  body: unknown;
  effectMayHaveCompleted: boolean;
}

export class JavaBridgeHttpError extends Error {
  readonly code = 'java_bridge_http';
  readonly status: number;
  readonly requestId: string;
  readonly method: JavaHttpMethod;
  readonly path: string;
  readonly body: unknown;
  readonly effectMayHaveCompleted: boolean;

  constructor(message: string, context: JavaBridgeHttpErrorContext) {
    super(message);
    this.name = 'JavaBridgeHttpError';
    this.status = context.status;
    this.requestId = context.requestId;
    this.method = context.method;
    this.path = context.path;
    this.body = context.body;
    this.effectMayHaveCompleted = context.effectMayHaveCompleted;
  }
}

/**
 * Raised when a mutating call may have reached Java but its outcome is unknown.
 * Callers must reconcile through a read tool instead of retrying blindly.
 */
export class JavaBridgeUncertainError extends Error {
  readonly code = 'effect_may_have_completed';
  readonly status = 504;
  readonly requestId: string;
  readonly method: JavaHttpMethod;
  readonly path: string;

  constructor(message: string, context: BridgeFailureContext) {
    super(message);
    this.name = 'JavaBridgeUncertainError';
    this.requestId = context.requestId;
    this.method = context.method;
    this.path = context.path;
  }
}

const MUTATING_METHODS: ReadonlySet<JavaHttpMethod> = new Set([
  'POST',
  'PUT',
  'PATCH',
  'DELETE',
]);

const DEFAULT_TIMEOUT_MS = 5_000;
const MIN_SECRET_LENGTH = 32;

/**
 * Signs and calls Java's internal HMAC boundary.
 *
 * The canonical contract is exactly `METHOD\nPATH\ntimestamp\nrequestId`, where
 * PATH is the servlet request URI without the query string. The body is not
 * signed, so body integrity depends on TLS or a private transport.
 */
export class JavaBridgeClient {
  private readonly baseUrl: string;
  private readonly secret: string;
  private readonly fetchImpl: typeof fetch;
  private readonly clock: () => number;
  private readonly requestIdFactory: () => string;
  private readonly timeoutMs: number;

  constructor(options: JavaBridgeClientOptions) {
    if (options.secret.length < MIN_SECRET_LENGTH) {
      throw new JavaBridgeConfigurationError(
        `Java bridge secret must be at least ${MIN_SECRET_LENGTH} characters`,
      );
    }
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.secret = options.secret;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.clock = options.clock ?? Date.now;
    this.requestIdFactory = options.requestIdFactory ?? randomUUID;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  async request<T = unknown>(
    input: JavaBridgeRequest<T>,
  ): Promise<JavaBridgeResponse<T>> {
    assertPath(input.path);
    const requestId = input.requestId ?? this.requestIdFactory();
    const timestamp = String(this.clock());
    const canonical = internalSignatureCanonicalPayload({
      method: input.method,
      path: input.path,
      timestamp,
      requestId,
    });
    const signature = createHmac('sha256', this.secret)
      .update(canonical, 'utf8')
      .digest('hex');

    const url = new URL(input.path, `${this.baseUrl}/`);
    for (const [key, value] of Object.entries(input.query ?? {})) {
      if (value !== undefined) url.searchParams.set(key, String(value));
    }

    const headers = new Headers({
      accept: 'application/json',
      'x-internal-service-sig': signature,
      'x-timestamp': timestamp,
      'x-request-id': requestId,
    });
    if (input.userToken !== undefined) {
      headers.set('authorization', input.userToken);
    }
    if (input.idempotencyKey !== undefined) {
      headers.set('x-idempotency-key', input.idempotencyKey);
    }

    const hasBody = input.body !== undefined && input.method !== 'GET';
    if (hasBody) headers.set('content-type', 'application/json');

    const timeoutMs = input.timeoutMs ?? this.timeoutMs;
    const timeoutSignal = AbortSignal.timeout(timeoutMs);
    const signal =
      input.signal === undefined
        ? timeoutSignal
        : AbortSignal.any([input.signal, timeoutSignal]);

    let response: Response;
    try {
      response = await this.fetchImpl(url, {
        method: input.method,
        headers,
        signal,
        ...(hasBody ? { body: JSON.stringify(input.body) } : {}),
      });
    } catch (error) {
      const request = {
        requestId,
        method: input.method,
        path: input.path,
      };
      if (MUTATING_METHODS.has(input.method)) {
        throw new JavaBridgeUncertainError(
          `Java call ${input.method} ${input.path} may have completed: ${messageOf(error)}`,
          request,
        );
      }
      throw new JavaBridgeTransportError(
        `Java read ${input.method} ${input.path} failed: ${messageOf(error)}`,
        request,
      );
    }

    let raw: string;
    try {
      raw = await response.text();
    } catch (error) {
      throw responseBodyFailure(
        `Java response body for ${input.method} ${input.path} could not be read`,
        input.method,
        input.path,
        requestId,
        error,
      );
    }

    let parsed: unknown;
    if (raw === '') {
      parsed = null;
    } else {
      try {
        parsed = JSON.parse(raw);
      } catch (error) {
        throw responseBodyFailure(
          `Java response for ${input.method} ${input.path} was not JSON`,
          input.method,
          input.path,
          requestId,
          error,
        );
      }
    }
    if (!response.ok) {
      throw new JavaBridgeHttpError(
        `Java call ${input.method} ${input.path} returned ${response.status}`,
        {
          status: response.status,
          requestId,
          method: input.method,
          path: input.path,
          body: parsed,
          effectMayHaveCompleted:
            MUTATING_METHODS.has(input.method) &&
            (response.status >= 500 ||
              response.status === 408 ||
              response.status === 504),
        },
      );
    }

    return {
      status: response.status,
      requestId,
      body: input.parse === undefined ? (parsed as T) : input.parse(parsed),
    };
  }
}

function assertPath(path: string): void {
  if (!path.startsWith('/') || path.includes('?') || path.includes('#')) {
    throw new JavaBridgeConfigurationError(
      'Java bridge path must be a servlet URI (leading slash, no query or fragment)',
    );
  }
}

function responseBodyFailure(
  message: string,
  method: JavaHttpMethod,
  path: string,
  requestId: string,
  cause: unknown,
): Error {
  const detail = `${message}: ${messageOf(cause)}`;
  const context = { requestId, method, path };
  return MUTATING_METHODS.has(method)
    ? new JavaBridgeUncertainError(detail, context)
    : new JavaBridgeTransportError(detail, context);
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

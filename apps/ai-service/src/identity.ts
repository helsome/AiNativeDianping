import type { Context } from 'hono';

import { javaIdSchema } from '@dianping/contracts';
import type { JavaBridgeClient } from '@dianping/ai-core';

import type { AiIdentityResolver, AiRequestIdentity } from './app.js';

interface JavaMeResponse {
  success?: boolean;
  data?: { id?: string | number } | null;
}

/**
 * Verifies the caller's bearer token against Java's `GET /user/me`. Java owns
 * user authentication; the AI service never accepts a self-asserted user id.
 */
export class JavaUserIdentityResolver implements AiIdentityResolver {
  private readonly bridge: JavaBridgeClient;

  constructor(bridge: JavaBridgeClient) {
    this.bridge = bridge;
  }

  async resolve(context: Context): Promise<AiRequestIdentity | null> {
    const authorization = context.req.header('authorization')?.trim();
    if (authorization === undefined || authorization === '') return null;
    const authToken = normalizeAuthorization(authorization);
    if (authToken === undefined) return null;

    try {
      const response = await this.bridge.request<JavaMeResponse>({
        method: 'GET',
        path: '/user/me',
        userToken: authToken,
      });
      if (response.body.success === false) return null;
      const id = response.body.data?.id;
      if (id === undefined || id === null) return null;
      const parsed = javaIdSchema.safeParse(id);
      return parsed.success ? { userId: parsed.data, authToken } : null;
    } catch {
      return null;
    }
  }
}

/**
 * Java reads the login token directly from the `authorization` header and
 * looks up `login:token:<token>`, so strip the HTTP bearer scheme before the
 * value reaches the bridge.
 */
function normalizeAuthorization(value: string): string | undefined {
  const match = /^Bearer\s+(.+)$/i.exec(value);
  const token = (match?.[1] ?? value).trim();
  return token === '' ? undefined : token;
}

import { createHash } from 'node:crypto';

declare const userScopeHashBrand: unique symbol;

export type UserScopeHash = string & {
  readonly [userScopeHashBrand]: 'UserScopeHash';
};

export const USER_SCOPE_HASH_PATTERN = /^[a-f0-9]{64}$/;

export function isUserScopeHash(value: string): value is UserScopeHash {
  return USER_SCOPE_HASH_PATTERN.test(value);
}

/**
 * Anonymous Mem0 scope. The only identifier that may leave the process is
 * `sha256("dp-user:v1:" + userId)`, never the raw user id or profile fields.
 */
export function hashUserScope(userId: string): UserScopeHash {
  if (typeof userId !== 'string' || userId.length === 0) {
    throw new TypeError('userId must be a non-empty string');
  }
  const digest = createHash('sha256')
    .update(`dp-user:v1:${userId}`, 'utf8')
    .digest('hex');
  return digest as UserScopeHash;
}

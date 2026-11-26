import { createHash } from 'node:crypto';

import { javaIdSchema } from '@dianping/contracts';

import {
  UgcConfigurationError,
  type UgcAuditRecord,
  type UgcGovernanceEvent,
} from './types.js';

const JAVA_ID_PATTERN = /^(0|[1-9]\d*)$/;
const SHA256_HEX_PATTERN = /^[a-f0-9]{64}$/;

/**
 * Stable ledger identity for one broker event. The id comes from Java and is
 * preserved verbatim across broker redelivery and scoped pipeline dedup.
 */
export function eventKeyOf(event: UgcGovernanceEvent): string {
  return event.eventId;
}

/** Deterministic audit identity: re-recording the same fact is a no-op. */
export function auditIdOf(input: {
  eventKey: string;
  step: string;
  action: string;
  targetType: string;
  targetId: string;
}): string {
  return sha256Hex(
    [
      input.eventKey,
      input.step,
      input.action,
      input.targetType,
      input.targetId,
    ].join('\u0000'),
  );
}

export function buildAuditRecord(input: {
  event: UgcGovernanceEvent;
  step: UgcAuditRecord['step'];
  action: UgcAuditRecord['action'];
  targetType: UgcAuditRecord['targetType'];
  targetId: string;
  occurredAt: string;
  detail?: unknown;
}): UgcAuditRecord {
  const eventKey = eventKeyOf(input.event);
  return {
    auditId: auditIdOf({
      eventKey,
      step: input.step,
      action: input.action,
      targetType: input.targetType,
      targetId: input.targetId,
    }),
    eventKey,
    eventType: input.event.eventType,
    step: input.step,
    action: input.action,
    targetType: input.targetType,
    targetId: input.targetId,
    occurredAt: input.occurredAt,
    ...(input.detail === undefined ? {} : { detail: input.detail }),
  };
}

/** Per-step idempotency key passed to Java writes. */
export function stepIdempotencyKey(
  contextIdempotencyKey: string,
  step: string,
  targetId: string,
): string {
  return sha256Hex([contextIdempotencyKey, step, targetId].join('\u0000'));
}

export function requireJavaId(value: string, field: string): string {
  if (!JAVA_ID_PATTERN.test(value)) {
    throw new UgcConfigurationError(`${field} must be a Java decimal id`);
  }
  return value;
}

export function requireJavaIdInput(value: unknown, field: string): string {
  const parsed = javaIdSchema.safeParse(value);
  if (!parsed.success) {
    throw new UgcConfigurationError(`${field} must be a Java decimal id`);
  }
  return parsed.data;
}

export function assertDocVersionHash(value: string, label: string): void {
  if (!SHA256_HEX_PATTERN.test(value)) {
    throw new UgcConfigurationError(
      `${label} must be a genuine 64-character lowercase sha-256 hex digest`,
    );
  }
}

export function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

export function isStaleInstant(
  incoming: string,
  watermark: string | undefined,
): boolean {
  if (watermark === undefined) return false;
  const incomingMs = Date.parse(incoming);
  const watermarkMs = Date.parse(watermark);
  if (!Number.isFinite(incomingMs) || !Number.isFinite(watermarkMs)) {
    throw new UgcConfigurationError('event instants must be valid ISO-8601');
  }
  return incomingMs < watermarkMs;
}

export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

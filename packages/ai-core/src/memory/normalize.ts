import { MemoryValidationError } from './errors.js';

const EMAIL_PATTERN = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const PHONE_PATTERN = /(?:\+?86[-\s]?)?1[3-9]\d{9}/g;

export function normalizeFactKey(raw: string): string {
  return raw.trim().toLowerCase().replace(/\s+/g, ' ');
}

/**
 * Redacts direct identifiers before any text leaves the process for Mem0.
 * The user id is never included in the first place; this guards fact text that
 * may have been copied from a conversation.
 */
export function sanitizeOutboundText(text: string): string {
  return text
    .replace(EMAIL_PATTERN, '[redacted-email]')
    .replace(PHONE_PATTERN, '[redacted-phone]');
}

export function normalizeInstant(value: string, field: string): string {
  const parsed = Date.parse(value);
  if (Number.isNaN(parsed)) {
    throw new MemoryValidationError(`${field} must be an ISO-8601 instant`);
  }
  return new Date(parsed).toISOString();
}

export function requireNonEmptyString(value: string, field: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new MemoryValidationError(`${field} must be a non-empty string`);
  }
  return value;
}

import { z } from 'zod';

const decimalIdPattern = /^(0|[1-9]\d*)$/;

/**
 * Java ids are emitted as decimal strings (see Jackson ToStringSerializer on every exposed Long).
 * Numeric input stays accepted only as a transitional compatibility path for older callers and is
 * always normalized to a string.
 */
export const javaIdSchema = z
  .union([
    z.string().regex(decimalIdPattern),
    z.number().int().nonnegative().safe(),
  ])
  .transform((value) => String(value));

export const javaLocalDateTimeSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?$/);

export const instantSchema = z.string().datetime({ offset: true });
export const uuidSchema = z.string().uuid();

export type JavaId = z.output<typeof javaIdSchema>;

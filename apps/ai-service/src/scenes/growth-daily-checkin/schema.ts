import { javaIdSchema } from '@dianping/contracts';
import { z } from 'zod';

export const CHECKIN_SCENE_ID = 'growth.daily_checkin';
export const CHECKIN_TOOL_NAME = 'growth_daily_checkin';
export const CHECKIN_RECALL_TOP_K = 3;

const checkinLocationSourceSchema = z.enum(['provided', 'default']);

export const checkinLocationInputSchema = z
  .object({
    x: z.number().finite().min(-180).max(180),
    y: z.number().finite().min(-90).max(90),
    label: z.string().min(1).max(64).optional(),
    area: z.string().min(1).max(128).optional(),
  })
  .strict();

export const checkinMetadataSchema = z.object({
  location: checkinLocationInputSchema.optional(),
});

export const checkinLocationSchema = z
  .object({
    x: z.number().finite().min(-180).max(180),
    y: z.number().finite().min(-90).max(90),
    label: z.string().min(1).max(64),
    source: checkinLocationSourceSchema,
    area: z.string().min(1).max(128).optional(),
  })
  .strict();

export const checkinToolInputSchema = z
  .object({
    location: checkinLocationSchema,
    memoryQuery: z.string().min(1).max(8_000),
    recallTopK: z.number().int().min(1).max(50),
  })
  .strict();

export const checkinStreakSchema = z
  .object({
    days: z.number().int().nonnegative().nullable(),
    status: z.enum(['ok', 'unavailable']),
    scope: z.literal('current_month'),
    reason: z.string().nullable(),
  })
  .strict();

export const checkinMilestoneSchema = z
  .object({
    targetDays: z.number().int().positive(),
    progressDays: z.number().int().nonnegative(),
    remainingDays: z.number().int().nonnegative(),
    completed: z.boolean(),
    schedule: z.array(z.number().int().positive()).min(1),
  })
  .strict();

export const checkinProfileSchema = z
  .object({
    available: z.boolean(),
    status: z.enum(['ok', 'missing', 'unavailable']),
    userId: javaIdSchema,
    city: z.string().max(64).nullable(),
    credits: z.number().int().nonnegative().nullable(),
    level: z.boolean().nullable(),
    reason: z.string().nullable(),
  })
  .strict();

export const checkinMemorySchema = z
  .object({
    status: z.enum(['hit', 'empty', 'unavailable']),
    hitCount: z.number().int().nonnegative(),
    appliedPreference: z.string().nullable(),
    reason: z.string().nullable(),
  })
  .strict();

export const checkinSuggestionRowSchema = z
  .object({
    shopId: javaIdSchema,
    name: z.string().min(1).max(128),
    area: z.string().max(128).nullable(),
    avgPrice: z.number().int().nonnegative().nullable(),
    scoreOutOfFive: z.number().min(0).max(5),
    distanceMeters: z.number().nonnegative().nullable(),
  })
  .strict();

export const checkinSuggestionsSchema = z
  .object({
    status: z.enum(['ok', 'unavailable']),
    reason: z.string().nullable(),
    location: z
      .object({
        x: z.number().finite().min(-180).max(180),
        y: z.number().finite().min(-90).max(90),
        label: z.string().min(1).max(64),
        source: checkinLocationSourceSchema,
        area: z.string().nullable(),
      })
      .strict(),
    defaultLocationNotice: z.string().nullable(),
    rows: z.array(checkinSuggestionRowSchema),
    total: z.number().int().nonnegative().nullable(),
  })
  .strict();

export const checkinStreakCardSchema = z
  .object({
    kind: z.literal('checkin_streak_card'),
    sceneId: z.literal(CHECKIN_SCENE_ID),
    todaySigned: z.literal(true),
    sign: z
      .object({
        requestSucceeded: z.literal(true),
        idempotentReplaySafe: z.literal(true),
      })
      .strict(),
    streak: checkinStreakSchema,
    milestone: checkinMilestoneSchema.nullable(),
    profile: checkinProfileSchema,
    suggestions: checkinSuggestionsSchema,
    memory: checkinMemorySchema,
  })
  .strict();

export const checkinOutputSchema = z
  .object({
    summary: z.string().min(1),
    toolName: z.literal(CHECKIN_TOOL_NAME),
    result: checkinStreakCardSchema,
  })
  .strict();

export type CheckinToolInput = z.output<typeof checkinToolInputSchema>;
export type CheckinOutput = z.output<typeof checkinOutputSchema>;
export type CheckinStreakCard = z.output<typeof checkinStreakCardSchema>;
export type CheckinProfile = z.output<typeof checkinProfileSchema>;
export type CheckinSuggestions = z.output<typeof checkinSuggestionsSchema>;

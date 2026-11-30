import { z } from 'zod';

import { QUICK_FIND_DEFAULT_LOCATION } from '../lbs-quick-find/parse.js';
import { quickFindLocationInputSchema } from '../lbs-quick-find/schema.js';

export const diningLocationSchema = z
  .object({
    x: z.number().finite().min(-180).max(180),
    y: z.number().finite().min(-90).max(90),
    source: z.enum(['provided', 'default']),
    area: z.string().max(128).nullable(),
    notice: z.string().max(160).nullable(),
  })
  .strict();

export type DiningLocation = z.output<typeof diningLocationSchema>;

const locationMetadata = z.object({
  location: quickFindLocationInputSchema.optional(),
});

export function diningLocation(
  metadata: unknown,
  area: string | null,
): DiningLocation {
  const parsed = locationMetadata.safeParse(metadata ?? {});
  const provided = parsed.success ? parsed.data.location : undefined;
  if (provided !== undefined) {
    return {
      x: provided.x,
      y: provided.y,
      source: 'provided',
      area: area ?? provided.area ?? null,
      notice: null,
    };
  }
  return {
    x: QUICK_FIND_DEFAULT_LOCATION.x,
    y: QUICK_FIND_DEFAULT_LOCATION.y,
    source: 'default',
    area,
    notice:
      area === null
        ? '未提供实际定位，按杭州拱宸桥演示坐标搜索。'
        : '未提供实际定位，按指定商圈搜索。',
  };
}

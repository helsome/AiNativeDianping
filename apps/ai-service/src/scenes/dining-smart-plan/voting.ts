import { javaIdSchema } from '@dianping/contracts';
import { z } from 'zod';

export const diningVoteOptionSchema = z
  .object({
    shopId: javaIdSchema,
    label: z.string().min(1).max(128),
    listPricePerPersonCents: z.number().int().nonnegative(),
    finalPricePerPersonCents: z.number().int().nonnegative(),
    savingsPerPersonCents: z.number().int().nonnegative(),
    pros: z.array(z.string().min(1).max(800)).min(1).max(3),
    cons: z.array(z.string().min(1).max(300)).max(3),
    evidenceGaps: z.array(z.string().min(1).max(300)).max(16),
  })
  .strict()
  .refine(
    (option) =>
      option.listPricePerPersonCents - option.finalPricePerPersonCents ===
      option.savingsPerPersonCents,
    { message: 'Vote savings must equal list price minus final price' },
  );

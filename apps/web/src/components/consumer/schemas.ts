import { z } from 'zod';
import { shopRankingCardSchema } from '../../../../ai-service/src/scenes/lbs-quick-find/schema';
import { checkinStreakCardSchema } from '../../../../ai-service/src/scenes/growth-daily-checkin/schema';
import { diningPlanCardSchema } from '../../../../ai-service/src/scenes/dining-smart-plan/schema';
import { feedDigestCardSchema } from '../../../../ai-service/src/scenes/social-feed-digest/schema';
import {
  reviewContextCardSchema,
  ugcReviewReceiptSchema,
} from '../../../../ai-service/src/scenes/ugc-review-copilot/schema';
export { supportTroubleshootOutputSchema } from '../../../../ai-service/src/scenes/support-troubleshoot/schema';
export {
  seckillProposalCardSchema,
  seckillBuyResultSchema,
} from '../../../../ai-service/src/scenes/seckill-guarded-buy/schema';
export const businessCardSchema = z.union([
  shopRankingCardSchema,
  checkinStreakCardSchema,
  diningPlanCardSchema,
  feedDigestCardSchema,
  reviewContextCardSchema,
  ugcReviewReceiptSchema,
]);
export type BusinessCard = z.output<typeof businessCardSchema>;
export function parseCard(output: unknown): BusinessCard | null {
  const direct = businessCardSchema.safeParse(output);
  if (direct.success) return direct.data;
  if (output && typeof output === 'object' && 'result' in output) {
    const nested = businessCardSchema.safeParse(output.result);
    if (nested.success) return nested.data;
  }
  return null;
}

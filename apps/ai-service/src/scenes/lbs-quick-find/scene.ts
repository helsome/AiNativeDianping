import type { SceneManifest } from '@dianping/ai-core';

import { diningIntent } from './intent.js';
import { parseQuickFindInput } from './parse.js';
import {
  QUICK_FIND_SCENE_ID,
  QUICK_FIND_TOOL_NAME,
  quickFindOutputSchema,
  shopRankingCardSchema,
  type QuickFindOutput,
  type ShopRankingCard,
} from './schema.js';

const SORT_LABELS: Readonly<
  Record<ShopRankingCard['query']['sortBy'], string>
> = {
  distance: '距离',
  score: '评分',
  sold: '销量',
  avgPrice: '人均价格',
};

/** Strategy A scene: deterministic slot extraction plus one Java search call. */
export function createLbsQuickFindScene(): SceneManifest<QuickFindOutput> {
  return {
    sceneId: QUICK_FIND_SCENE_ID,
    title: '极速 LBS 精准找店',
    domain: 'lbs',
    strategy: 'fast_tool_route',
    modelTier: 'fast',
    allowedTools: [QUICK_FIND_TOOL_NAME],
    policy: {
      requireHitlFor: ['financial_write'],
      maxTurns: 1,
      maxToolCalls: 1,
      maxTokens: 1_024,
      timeoutMs: 8_000,
    },
    memory: { recallTopK: 0, writeMode: 'none' },
    knowledge: {
      enabled: false,
      requireVersionHash: false,
      onMissingEvidence: 'honest_gap',
    },
    degradation: {
      triggerOnPeakQps: false,
      fallbackStrategy: 'fast_tool_route',
    },
    matchIntent: ({ input }) => diningIntent(input) ? false : undefined,
    routing: {
      keywords: [
        '找附近',
        '附近',
        '1公里',
        '1km',
        '评分最高',
        '火锅',
        '咖啡',
        '咖啡馆',
        '人均',
        '销量前',
        '找店',
      ],
      estimatedCostUsd: 0,
      priority: 90,
    },
    outputSchema: quickFindOutputSchema,
    systemPrompt:
      'Parse one nearby shop request deterministically and execute exactly one Java /shop/search call.',
    fastPath: {
      toolName: QUICK_FIND_TOOL_NAME,
      buildArguments(input, request, execution) {
        return parseQuickFindInput(input, request.metadata, execution?.degraded ?? false);
      },
      summarize(result) {
        return summarizeCard(shopRankingCardSchema.parse(result));
      },
    },
  };
}

function summarizeCard(card: ShopRankingCard): string {
  if (!card.hasResults) {
    const reason = card.emptyReason ?? '没有找到符合条件的店铺。';
    return card.defaultLocationNotice === null
      ? reason
      : `${reason}${card.defaultLocationNotice}`;
  }

  const rows = card.rows
    .slice(0, 5)
    .map((row) => {
      const distance =
        row.distanceMeters === null
          ? ''
          : `，${Math.round(row.distanceMeters)} 米`;
      return `${row.name}（${row.scoreOutOfFive.toFixed(1)} 分${distance}）`;
    })
    .join('、');
  const totalNote =
    card.total > card.rowCount ? `，共 ${card.total} 家匹配` : '';
  const notice =
    card.defaultLocationNotice === null ? '' : `${card.defaultLocationNotice}`;
  const place = card.query.location.source === 'default' && card.query.area !== null && card.query.sortBy !== 'distance'
    ? card.query.area
    : `${card.query.location.label}半径 ${card.query.radiusMeters} 米内`;
  return `在${place}按${SORT_LABELS[card.query.sortBy]}排序找到 ${card.rowCount} 家店铺：${rows}${totalNote}。${notice}`;
}

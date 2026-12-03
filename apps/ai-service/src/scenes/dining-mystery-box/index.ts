import { javaIdSchema, type Shop } from '@dianping/contracts';
import {
  defineTool,
  type SceneManifest,
  type ToolDefinition,
} from '@dianping/ai-core';
import { z } from 'zod';

import { diningLocation } from '../dining-smart-plan/location.js';
import { diningLocationSchema } from '../dining-smart-plan/schema.js';
import { parseDiningInput } from '../dining-smart-plan/parse.js';
import {
  bestVoucher,
  diningMinutes,
  distanceMeters,
  openAt,
  recentOrders,
  recentOrderShops,
  searchShops,
  shopEvidence,
  shopVouchers,
  validCoordinates,
  type DiningReadDeps,
  type ShopEvidence,
} from './reads.js';

export const MYSTERY_BOX_SCENE_ID = 'dining.mystery_box';
export const MYSTERY_BOX_TOOL = 'dining_mystery_box';
const styles = ['稳妥高分', '省钱有券', '换换口味'] as const;
const metadataSchema = z.object({
  excludedShopIds: z.array(javaIdSchema).max(30).optional(),
});
const candidateSchema = z
  .object({
    style: z.enum([...styles, '省钱优先']),
    shopId: javaIdSchema,
    name: z.string().min(1).max(128),
    distanceMeters: z.number().int().nonnegative().nullable(),
    reason: z.string().min(1).max(300),
    voucherSavingsCents: z.number().int().positive().nullable(),
    action: z.discriminatedUnion('kind', [
      z.object({ kind: z.literal('shop'), shopId: javaIdSchema }).strict(),
      z
        .object({
          kind: z.literal('voucher'),
          shopId: javaIdSchema,
          voucherId: javaIdSchema,
        })
        .strict(),
    ]),
  })
  .strict();

export const mysteryBoxCardSchema = z
  .object({
    kind: z.literal('dining_mystery_box_card'),
    sceneId: z.literal(MYSTERY_BOX_SCENE_ID),
    location: diningLocationSchema,
    meal: z.enum(['午餐', '晚餐', '夜宵']),
    cards: z.array(candidateSchema).max(3),
    excludedShopIds: z.array(javaIdSchema).max(30),
    evidenceGaps: z.array(z.string().min(1).max(300)).max(12),
    summary: z.string().min(1).max(300),
  })
  .strict();

const outputSchema = z
  .object({
    summary: z.string(),
    toolName: z.literal(MYSTERY_BOX_TOOL),
    result: mysteryBoxCardSchema,
  })
  .strict();

type Candidate = {
  shop: Shop;
  distance: number | null;
  available: boolean;
  offer: ReturnType<typeof bestVoucher>;
};
type DietaryRequirement = { kind: 'allergy' | 'taboo'; term: string };

export function createDiningMysteryBoxScene(): SceneManifest {
  return {
    sceneId: MYSTERY_BOX_SCENE_ID,
    title: '今天吃什么盲盒',
    domain: 'dining',
    strategy: 'fast_tool_route',
    modelTier: 'deterministic',
    allowedTools: [MYSTERY_BOX_TOOL],
    policy: {
      requireHitlFor: [],
      maxTurns: 1,
      maxToolCalls: 1,
      maxTokens: 1_024,
      timeoutMs: 10_000,
    },
    memory: { recallTopK: 0, writeMode: 'none' },
    knowledge: {
      enabled: true,
      requireVersionHash: false,
      onMissingEvidence: 'honest_gap',
    },
    degradation: {
      triggerOnPeakQps: false,
      fallbackStrategy: 'fast_tool_route',
    },
    routing: {
      keywords: [
        '今天吃什么',
        '吃什么盲盒',
        '盲盒',
        '抽三个盲盒',
        '不知道吃什么',
      ],
      priority: 95,
      estimatedCostUsd: 0,
    },
    outputSchema,
    systemPrompt:
      'Return up to three different dining recommendations based on available evidence.',
    fastPath: {
      toolName: MYSTERY_BOX_TOOL,
      buildArguments: () => ({}),
      summarize: (result) => mysteryBoxCardSchema.parse(result).summary,
    },
    summarizeSessionTurn(output) {
      const parsed = outputSchema.safeParse(output);
      return parsed.success
        ? {
            slots: {
              rejectedShops: parsed.data.result.excludedShopIds.slice(0, 12),
            },
            shopIds: parsed.data.result.cards.map(({ shopId }) => shopId),
          }
        : undefined;
    },
  };
}

export function createDiningMysteryBoxTool(
  deps: DiningReadDeps,
): ToolDefinition {
  return defineTool({
    name: MYSTERY_BOX_TOOL,
    description:
      'Read nearby shops, scoped orders, dietary constraints and vouchers to assemble dining options.',
    permission: 'read',
    requiresAuth: true,
    inputSchema: z.object({}).strict(),
    async execute(_input, context) {
      const now = (deps.clock ?? (() => new Date()))();
      const minutes = diningMinutes(now);
      const meal =
        minutes < 5 * 60 || minutes >= 21 * 60
          ? '夜宵'
          : minutes < 15 * 60
            ? '午餐'
            : '晚餐';
      const constraints = parseDiningInput(
        context.runInput?.input ?? '',
      ).constraints;
      const location = diningLocation(
        context.runInput?.metadata,
        constraints.area,
      );
      const prior = context.sessionHistory?.[0];
      const suppliedExclusions = metadataSchema.safeParse(
        context.runInput?.metadata ?? {},
      );
      const rememberedExclusions = z
        .array(javaIdSchema)
        .max(12)
        .safeParse(prior?.slots['rejectedShops']);
      const requestsNewOptions =
        /换一批|换几个|不要上一轮|这些(?:店)?都不想|重新抽/u.test(
          context.runInput?.input ?? '',
        );
      const excluded = new Set(
        [
          ...(rememberedExclusions.success ? rememberedExclusions.data : []),
          ...(suppliedExclusions.success
            ? (suppliedExclusions.data.excludedShopIds ?? [])
            : []),
          ...(requestsNewOptions ? (prior?.shopIds ?? []) : []),
        ].slice(0, 30),
      );
      const gaps = new Set<string>();
      const [shops, recent, memory] = await Promise.all([
        searchShops(deps.bridge, context, location, { typeId: '1', size: 12 }),
        recentOrders(deps.bridge, context, now),
        loadDietaryMemory(deps.memory, context.userId),
      ]);
      if (shops === null) gaps.add('Java 门店搜索暂不可用。');
      if (recent === null)
        gaps.add('近期订单暂无法核验，可能出现曾下过单的门店。');
      if (memory === null) gaps.add('饮食记忆读取失败，暂不推荐门店。');
      else if (deps.memory === undefined)
        gaps.add('未连接饮食记忆，无法核验已保存忌口。');
      const dietary: DietaryRequirement[] = [
        ...(memory ?? []),
        ...constraints.dietary.map(({ kind, term }) => ({
          kind: kind === 'allergy' ? ('allergy' as const) : ('taboo' as const),
          term,
        })),
      ];
      const hydrated = await Promise.all(
        (memory === null ? [] : (shops ?? []))
          .filter(
            (shop) =>
              !excluded.has(shop.id) &&
              (constraints.budgetPerPersonCents === null ||
                (shop.avgPrice != null &&
                  shop.avgPrice * 100 <= constraints.budgetPerPersonCents)),
          )
          .map(async (shop) => {
            const [vouchers, evidence] = await Promise.all([
              shopVouchers(deps.bridge, context, shop.id),
              dietary.length === 0
                ? undefined
                : shopEvidence(
                    deps.knowledge,
                    shop.id,
                    dietary.map(({ term }) => term + ' 饮食过敏忌口').join(' '),
                  ),
            ]);
            return { shop, vouchers, evidence };
          }),
      );
      const activeVoucherShops = new Map<string, string>();
      for (const { shop, vouchers } of hydrated) {
        if (vouchers === null) gaps.add('部分门店在售优惠券无法核验。');
        for (const voucher of vouchers ?? []) {
          if (voucher.shopId == null || voucher.shopId === shop.id) {
            activeVoucherShops.set(voucher.id, shop.id);
          }
        }
      }
      const history =
        hydrated.length === 0 || recent === null
          ? undefined
          : await recentOrderShops(
              deps.bridge,
              context,
              recent,
              activeVoucherShops,
            );
      if (history !== undefined && history.unresolved > 0) {
        gaps.add('部分近期订单无法核验对应门店，排重只覆盖已查到的门店。');
      }
      const rows = hydrated.flatMap(
        ({ shop, vouchers, evidence }): Candidate[] => {
          if (history?.shopIds.has(shop.id) === true) return [];
          if (!isEligible(shop.name, dietary, evidence)) {
            gaps.add('已排除过敏风险或饮食约束缺乏可靠证据的门店。');
            return [];
          }
          const hours = openAt(shop.openHours, minutes);
          if (hours !== 'open')
            gaps.add('部分门店当前营业状态需在出发前再确认。');
          return [
            {
              shop,
              distance:
                validCoordinates(shop) &&
                (location.source === 'provided' || location.area === null)
                  ? distanceMeters(location, shop)
                  : null,
              available: hours === 'open',
              offer: bestVoucher(shop, vouchers ?? [], now),
            },
          ];
        },
      );
      const cards = pickCards(rows, meal);
      if (cards.length < styles.length)
        gaps.add('可验证且未重复的门店不足三家。');
      const card = mysteryBoxCardSchema.parse({
        kind: 'dining_mystery_box_card',
        sceneId: MYSTERY_BOX_SCENE_ID,
        location,
        meal,
        cards,
        excludedShopIds: [...excluded],
        evidenceGaps: [...gaps],
        summary:
          cards.length > 0
            ? meal + '盲盒选了' + cards.length + '家门店。'
            : '当前没有符合条件且可核验的门店。',
      });
      return { content: JSON.stringify(card), data: card };
    },
  });
}

function pickCards(rows: readonly Candidate[], meal: string) {
  const used = new Set<string>();
  const picks: Array<z.input<typeof candidateSchema>> = [];
  const rankings = [
    (a: Candidate, b: Candidate) => b.shop.score - a.shop.score,
    (a: Candidate, b: Candidate) =>
      (b.offer?.quote.savingsPerPersonCents ?? 0) -
        (a.offer?.quote.savingsPerPersonCents ?? 0) ||
      (a.shop.avgPrice ?? Infinity) - (b.shop.avgPrice ?? Infinity),
    (a: Candidate, b: Candidate) => a.shop.sold - b.shop.sold,
  ];
  for (const [index, style] of styles.entries()) {
    const rank = rankings[index];
    if (rank === undefined) continue;
    const candidate = rows
      .filter(({ shop }) => !used.has(shop.id))
      .sort(
        (a, b) =>
          Number(b.available) - Number(a.available) ||
          rank(a, b) ||
          (a.distance ?? Infinity) - (b.distance ?? Infinity) ||
          a.shop.id.localeCompare(b.shop.id),
      )[0];
    if (candidate === undefined) continue;
    const { shop, offer } = candidate;
    used.add(shop.id);
    const savings = offer?.quote.savingsPerPersonCents ?? null;
    const reason =
      index === 0
        ? 'Java 门店评分 ' + (shop.score / 10).toFixed(1) + ' 分。'
        : index === 1 && savings !== null
          ? '按当前券面额估算每人少付 ' + (savings / 100).toFixed(2) + ' 元。'
          : index === 1 && shop.avgPrice != null
            ? '门店标注人均 ' + shop.avgPrice + ' 元，暂无可核验的券后优惠。'
            : '在未重复的候选中换一家，供' + meal + '参考。';
    picks.push({
      style: index === 1 && savings === null ? '省钱优先' : style,
      shopId: shop.id,
      name: shop.name,
      reason,
      distanceMeters: candidate.distance,
      voucherSavingsCents: savings,
      action:
        offer === undefined
          ? { kind: 'shop', shopId: shop.id }
          : { kind: 'voucher', shopId: shop.id, voucherId: offer.voucher.id },
    });
  }
  return picks;
}

async function loadDietaryMemory(
  memory: DiningReadDeps['memory'],
  userId: string,
): Promise<DietaryRequirement[] | null> {
  if (memory === undefined) return [];
  try {
    return (await memory.listUserMemories(userId)).flatMap(
      (item): DietaryRequirement[] => {
        if (item.state !== 'confirmed' || !item.locked) return [];
        const kind = item.tags.includes('allergy')
          ? 'allergy'
          : item.tags.includes('dietary_taboo')
            ? 'taboo'
            : null;
        if (kind === null) return [];
        const keyedTerm =
          /^dining\.(?:allergy|taboo)\.([\p{L}\p{N}]{1,16})$/u.exec(
            item.factKey,
          )?.[1];
        const knownTerm = [
          '海鲜',
          '花生',
          '坚果',
          '牛奶',
          '鸡蛋',
          '麸质',
          '辣',
          '香菜',
          '素食',
        ].find((term) => item.content.includes(term));
        return [{ kind, term: keyedTerm ?? knownTerm ?? '' }];
      },
    );
  } catch {
    return null;
  }
}

function isEligible(
  name: string,
  constraints: readonly DietaryRequirement[],
  evidence: ShopEvidence | undefined,
): boolean {
  return constraints.every(({ kind, term }) => {
    if (term.length === 0) return false;
    const match =
      term === '海鲜'
        ? /海鲜|海味|鱼|虾|蟹|贝|寿司|刺身/u.test(name)
        : name.includes(term);
    if (match) return false;
    const dimensions = evidence?.dimensions ?? [];
    const prefix = kind === 'allergy' ? 'allergen' : 'dietary';
    if (dimensions.includes(prefix + '_conflict:' + term)) return false;
    return (
      kind === 'taboo' ||
      (evidence?.hash != null && dimensions.includes('allergen_safe:' + term))
    );
  });
}

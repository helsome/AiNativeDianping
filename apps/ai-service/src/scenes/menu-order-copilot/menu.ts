import type { MemoryRecallHit } from '@dianping/ai-core';
import {
  imageAttachmentsSchema,
  javaIdSchema,
  type Voucher,
} from '@dianping/contracts';
import { z } from 'zod';

export const MENU_SCENE_ID = 'dining.menu_copilot';
export const MENU_PLAN_TOOL = 'menu_build_plan';
export const MENU_REFERENCE_TOOL = 'menu_voucher_reference';
export const MENU_AGENT_PROMPT = 'Dianping grounded menu assistant.';

export const menuRequestSchema = z.object({
  shopId: javaIdSchema,
  partySize: z.number().int().min(1).max(12),
  budgetCents: z.number().int().min(1).max(200_000),
  imageAttachments: imageAttachmentsSchema.min(1),
  dietaryTerms: z.array(z.string().trim().min(1).max(24)).max(10).default([]),
});

const menuItemSchema = z
  .object({
    name: z.string().trim().min(1).max(90),
    priceCents: z.number().int().positive().max(200_000).nullable(),
    printedIngredients: z
      .array(z.string().trim().min(1).max(35))
      .min(1)
      .max(16)
      .nullable(),
  })
  .strict();

export const menuTranscriptionSchema = z
  .object({
    items: z.array(menuItemSchema).max(24),
  })
  .strict();

const couponSchema = z
  .object({
    voucherId: javaIdSchema,
    title: z.string(),
    savingsCents: z.number().int().positive(),
    minimumSpendCents: z.number().int().positive(),
  })
  .strict();

const planSchema = z
  .object({
    portions: z
      .array(
        z
          .object({
            name: z.string(),
            priceCents: z.number().int().positive(),
            quantity: z.number().int().positive(),
          })
          .strict(),
      )
      .min(1)
      .max(12),
    subtotalCents: z.number().int().nonnegative(),
    estimatedPayableCents: z.number().int().nonnegative(),
    coupon: couponSchema.nullable(),
  })
  .strict();

export const menuPlanCardSchema = z
  .object({
    kind: z.literal('menu_plan_card'),
    sceneId: z.literal(MENU_SCENE_ID),
    status: z.enum(['planned', 'no_plan', 'degraded']),
    shopId: javaIdSchema,
    shopName: z.string(),
    partySize: z.number().int().positive().nullable(),
    budgetCents: z.number().int().positive().nullable(),
    dietaryTerms: z.array(z.string()),
    recognizedItems: z.array(menuItemSchema),
    excludedItems: z.array(
      z
        .object({
          name: z.string(),
          reason: z.enum([
            'unreadable_price',
            'missing_ingredients',
            'dietary_conflict',
            'dietary_context_unavailable',
          ]),
        })
        .strict(),
    ),
    estimate: planSchema.nullable(),
    couponReference: z.array(couponSchema),
    evidenceGaps: z.array(z.string()),
  })
  .strict();

export const menuPlanOutputSchema = z
  .object({
    summary: z.string(),
    toolName: z.enum([MENU_PLAN_TOOL, MENU_REFERENCE_TOOL]),
    result: menuPlanCardSchema,
  })
  .strict();

export type MenuPlanCard = z.output<typeof menuPlanCardSchema>;
export type MenuRequest = z.output<typeof menuRequestSchema>;
type MenuItem = z.output<typeof menuItemSchema>;
type Coupon = z.output<typeof couponSchema>;
type Exclusion = MenuPlanCard['excludedItems'][number];

const DIETARY_ALIASES: Readonly<Record<string, readonly string[]>> = {
  海鲜: [
    '鱼',
    '虾',
    '蟹',
    '贝',
    '蚝',
    '蚌',
    '蛤',
    '鱿',
    '章鱼',
    '扇贝',
    '海鲜',
    '鲍',
    '海参',
    '鱼露',
    '蚝油',
    'seafood',
    'shellfish',
    'fish',
    'shrimp',
    'prawn',
    'crab',
    'oyster',
    'squid',
  ],
  花生: ['花生', '地瓜仁', 'peanut', 'groundnut'],
  坚果: [
    '坚果',
    '核桃',
    '杏仁',
    '腰果',
    '榛子',
    '巴旦木',
    '榛果',
    '开心果',
    '松子',
    '澳洲坚果',
    'almond',
    'cashew',
    'nut',
    'pistachio',
  ],
  牛奶: [
    '牛奶',
    '乳',
    '奶油',
    '黄油',
    '芝士',
    '奶酪',
    'milk',
    'butter',
    'cream',
    'cheese',
    'whey',
  ],
  鸡蛋: ['鸡蛋', '蛋', 'egg'],
  麸质: [
    '麸质',
    '小麦',
    '面粉',
    '面条',
    '面包',
    '面筋',
    '大麦',
    '黑麦',
    'wheat',
    'gluten',
    'flour',
  ],
  辣: ['辣', '小米椒', '朝天椒', 'chili', 'chilli', 'spicy'],
  素食: [
    '鱼',
    '虾',
    '蟹',
    '贝',
    '蚝',
    '肉',
    '鸡',
    '鸭',
    '牛',
    '羊',
    '猪',
    '鱼露',
    '鸡汤',
    '蚝油',
    'meat',
    'beef',
    'pork',
    'fish',
    'chicken',
    'shrimp',
  ],
};

export function memoryDietary(hits: readonly MemoryRecallHit[]): {
  terms: string[];
  unresolved: boolean;
} {
  const terms = new Set<string>();
  let unresolved = false;
  for (const hit of hits) {
    const content = hit.content.normalize('NFKC');
    if (hit.tags.includes('allergy')) {
      const term =
        /(?:对\s*)?([\p{Script=Han}]{1,8}|[a-z][a-z -]{1,22})\s*过敏/iu
          .exec(content)?.[1]
          ?.replace(/^(?:用户|本人|我们|我|他|她|朋友|同事|同学|对)+/u, '');
      if (term !== undefined && term !== '') terms.add(term);
      else unresolved = true;
    }
    if (hit.tags.includes('dietary_taboo')) {
      const term =
        /(?:不吃|忌口[:：]?\s*)([\p{Script=Han}]{1,8}|[a-z][a-z -]{1,22})/iu.exec(
          content,
        )?.[1];
      if (/吃素|素食/u.test(content)) terms.add('素食');
      else if (term !== undefined && term !== '') terms.add(term);
      else unresolved = true;
    }
  }
  return { terms: [...terms], unresolved };
}

export function availableCoupons(vouchers: readonly Voucher[]): Coupon[] {
  return vouchers
    .flatMap((voucher) => {
      if (
        voucher.type !== 0 ||
        (voucher.status != null && voucher.status !== 1) ||
        !Number.isSafeInteger(voucher.actualValue) ||
        !Number.isSafeInteger(voucher.payValue) ||
        voucher.actualValue > 500_000 ||
        voucher.actualValue <= voucher.payValue
      )
        return [];
      const savingsCents = voucher.actualValue - voucher.payValue;
      let minimumSpendCents = voucher.actualValue;
      const rules = (voucher.rules ?? '')
        .normalize('NFKC')
        .split(/[;。\n]+/u)
        .map((text) => text.trim())
        .filter(Boolean);
      for (const rule of rules) {
        if (
          /^(?:每(?:桌|单|笔|次)限用一张|不可兑换现金|全时段可用)$/u.test(rule)
        )
          continue;
        const threshold =
          /^(?:消费)?满\s*(\d{1,4}(?:\.\d{1,2})?)\s*元(?:可用|\s*减\s*(\d{1,4}(?:\.\d{1,2})?)\s*元)$/u.exec(
            rule,
          );
        if (
          threshold === null ||
          (threshold[2] !== undefined &&
            Math.round(Number(threshold[2]) * 100) !== savingsCents)
        ) {
          return [];
        }
        minimumSpendCents = Math.max(
          minimumSpendCents,
          Math.round(Number(threshold[1]) * 100),
        );
      }
      return [
        {
          voucherId: voucher.id,
          title: voucher.title,
          savingsCents,
          minimumSpendCents,
        },
      ];
    })
    .sort(
      (left, right) =>
        right.savingsCents - left.savingsCents ||
        left.voucherId.localeCompare(right.voucherId),
    );
}

export function calculateMenu(options: {
  request: MenuRequest;
  recognizedItems: readonly MenuItem[];
  coupons: readonly Coupon[];
  dietaryTerms: string[];
  dietaryContextUnavailable: boolean;
}): Pick<MenuPlanCard, 'excludedItems' | 'estimate' | 'evidenceGaps'> {
  const { request, coupons, dietaryTerms, dietaryContextUnavailable } = options;
  const excludedItems: Exclusion[] = [];
  const evidenceGaps: string[] = [
    '菜单与优惠券只能估算账单。请向店员确认完整配料和交叉接触情况。',
  ];
  const eligible: Array<MenuItem & { priceCents: number }> = [];
  for (const item of options.recognizedItems) {
    const subject = [item.name, ...(item.printedIngredients ?? [])]
      .join(' ')
      .normalize('NFKC')
      .toLowerCase();
    const conflict = dietaryTerms.some((term) =>
      (Object.hasOwn(DIETARY_ALIASES, term)
        ? (DIETARY_ALIASES[term] ?? [term])
        : [term]
      ).some((alias) => subject.includes(alias.toLowerCase())),
    );
    if (item.priceCents === null)
      evidenceGaps.push(`${item.name}的价格不清楚。`);
    if (item.printedIngredients === null)
      evidenceGaps.push(`${item.name}未标明食材，请点单前向店员确认。`);
    if (conflict) {
      excludedItems.push({ name: item.name, reason: 'dietary_conflict' });
    } else if (item.priceCents === null) {
      excludedItems.push({ name: item.name, reason: 'unreadable_price' });
    } else if (item.printedIngredients === null) {
      excludedItems.push({ name: item.name, reason: 'missing_ingredients' });
    } else if (dietaryContextUnavailable) {
      excludedItems.push({
        name: item.name,
        reason: 'dietary_context_unavailable',
      });
    } else {
      eligible.push({ ...item, priceCents: item.priceCents });
    }
  }
  if (dietaryContextUnavailable)
    evidenceGaps.push('确认过的忌口资料无法读取或含糊，请先明确忌口。');
  if (eligible.length === 0)
    return { excludedItems, estimate: null, evidenceGaps };

  const maxSubtotal = request.budgetCents + (coupons[0]?.savingsCents ?? 0);
  const sorted = eligible.sort(
    (left, right) =>
      left.priceCents - right.priceCents ||
      left.name.localeCompare(right.name, 'zh'),
  );
  let states = new Map<number, number[]>([[0, []]]);
  for (let portion = 0; portion < request.partySize; portion++) {
    const next = new Map<number, number[]>();
    for (const [subtotal, quantities] of states) {
      for (const [index, item] of sorted.entries()) {
        const cost = subtotal + item.priceCents;
        if (cost > maxSubtotal) break;
        if (next.has(cost)) continue;
        if (next.size >= 20_000) {
          evidenceGaps.push('菜单组合过多，请缩小预算或菜单范围。');
          return { excludedItems, estimate: null, evidenceGaps };
        }
        const counts = [...quantities];
        counts[index] = (counts[index] ?? 0) + 1;
        next.set(cost, counts);
      }
    }
    states = next;
  }
  let estimate: MenuPlanCard['estimate'] = null;
  for (const [subtotalCents, quantities] of states) {
    const coupon =
      coupons.find(
        (candidate) => subtotalCents >= candidate.minimumSpendCents,
      ) ?? null;
    const estimatedPayableCents = subtotalCents - (coupon?.savingsCents ?? 0);
    if (
      estimatedPayableCents > request.budgetCents ||
      (estimate !== null &&
        estimate.estimatedPayableCents <= estimatedPayableCents)
    )
      continue;
    estimate = {
      portions: sorted.flatMap((dish, i) => {
        const quantity = quantities[i] ?? 0;
        return quantity === 0
          ? []
          : [{ name: dish.name, priceCents: dish.priceCents, quantity }];
      }),
      subtotalCents,
      estimatedPayableCents,
      coupon,
    };
  }
  if (estimate === null)
    evidenceGaps.push('已识别并通过忌口筛选的菜品无法满足人数与预算。');
  return { excludedItems, estimate, evidenceGaps };
}

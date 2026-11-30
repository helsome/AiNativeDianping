import { javaIdSchema } from '@dianping/contracts';
import {
  defineTool,
  type DeterministicMockRule,
  type SceneManifest,
  type ToolDefinition,
} from '@dianping/ai-core';
import { z } from 'zod';

import { diningLocation } from '../dining-smart-plan/location.js';
import { parseDiningInput } from '../dining-smart-plan/parse.js';
import {
  diningLocationSchema,
  diningVoteOptionSchema,
} from '../dining-smart-plan/schema.js';
import {
  bestVoucher,
  distanceMeters,
  openAt,
  priceOf,
  searchShops,
  shopEvidence,
  shopVouchers,
  validCoordinates,
  type Coordinates,
  type DiningReadDeps,
} from '../dining-mystery-box/reads.js';
import type { Shop } from '@dianping/contracts';

export const ITINERARY_SCENE_ID = 'dining.itinerary_plan';
export const ITINERARY_TOOL = 'dining_itinerary_compose';
const PROMPT_MARKER = 'dining.itinerary_plan grounded composer';
const coordinateSchema = z
  .object({
    x: z.number().finite().min(-180).max(180),
    y: z.number().finite().min(-90).max(90),
  })
  .strict();
const stopSchema = z
  .object({
    stage: z.string().min(1).max(40),
    visitMinutes: z.number().int().min(0).max(2_879),
    shopId: javaIdSchema,
    name: z.string().min(1).max(128),
    coordinates: coordinateSchema,
    distanceFromPreviousMeters: z.number().int().nonnegative().nullable(),
    listPricePerPersonCents: z.number().int().nonnegative(),
    finalPricePerPersonCents: z.number().int().nonnegative(),
    hours: z.enum(['open', 'unknown']),
    evidenceHash: z
      .string()
      .regex(/^[a-f0-9]{64}$/u)
      .nullable(),
    evidenceSourceIds: z.array(javaIdSchema).max(12),
    historicalQueueMention: z.boolean(),
    evidenceGaps: z.array(z.string().min(1).max(300)).max(8),
  })
  .strict();

export const itineraryCardSchema = z
  .object({
    kind: z.literal('dining_itinerary_card'),
    sceneId: z.literal(ITINERARY_SCENE_ID),
    location: diningLocationSchema,
    degraded: z.boolean(),
    partySize: z.number().int().min(1).max(20),
    requestedStageCount: z.number().int().min(1).max(4),
    stops: z.array(stopSchema).max(4),
    totalDistanceMeters: z.number().int().nonnegative(),
    listTotalPerPersonCents: z.number().int().nonnegative(),
    estimatedTotalPerPersonCents: z.number().int().nonnegative(),
    budgetPerPersonCents: z.number().int().nonnegative().nullable(),
    groupBudgetCents: z.number().int().nonnegative().nullable(),
    estimatedPartyTotalCents: z.number().int().nonnegative(),
    voteOptions: z
      .array(
        diningVoteOptionSchema.safeExtend({ stage: z.string().min(1).max(40) }),
      )
      .max(8),
    evidenceGaps: z.array(z.string().min(1).max(300)).max(20),
    summary: z.string().min(1).max(300),
  })
  .strict()
  .superRefine((card, ctx) => {
    let previous: z.output<typeof stopSchema> | undefined;
    let totalDistance = 0;
    let list = 0;
    let estimate = 0;
    for (const stop of card.stops) {
      const expected =
        previous === undefined
          ? null
          : distanceMeters(previous.coordinates, stop.coordinates);
      if (stop.distanceFromPreviousMeters !== expected) {
        ctx.addIssue({
          code: 'custom',
          message: 'Inter-stop distances must match the coordinates',
        });
      }
      totalDistance += expected ?? 0;
      list += stop.listPricePerPersonCents;
      estimate += stop.finalPricePerPersonCents;
      if (
        (previous !== undefined &&
          stop.visitMinutes <= previous.visitMinutes) ||
        stop.finalPricePerPersonCents > stop.listPricePerPersonCents
      ) {
        ctx.addIssue({
          code: 'custom',
          message: 'Stops need increasing times and valid estimates',
        });
      }
      previous = stop;
    }
    if (
      card.estimatedPartyTotalCents !== estimate * card.partySize ||
      (card.groupBudgetCents !== null &&
        list * card.partySize > card.groupBudgetCents) ||
      totalDistance !== card.totalDistanceMeters ||
      list !== card.listTotalPerPersonCents ||
      estimate !== card.estimatedTotalPerPersonCents ||
      (card.budgetPerPersonCents !== null && list > card.budgetPerPersonCents)
    ) {
      ctx.addIssue({
        code: 'custom',
        message: 'Itinerary totals must match stops and stay within budget',
      });
    }
  });

const fastResultSchema = z
  .object({
    summary: z.string(),
    toolName: z.literal(ITINERARY_TOOL),
    result: itineraryCardSchema,
  })
  .strict();

export function createDiningItineraryScene(): SceneManifest {
  return {
    sceneId: ITINERARY_SCENE_ID,
    title: '半日探店动线和聚餐投票',
    domain: 'dining',
    strategy: 'grounded_agent_loop',
    modelTier: 'fast',
    allowedTools: [ITINERARY_TOOL],
    policy: {
      requireHitlFor: [],
      maxTurns: 3,
      maxToolCalls: 3,
      maxTokens: 6_144,
      timeoutMs: 45_000,
    },
    memory: { recallTopK: 0, writeMode: 'none' },
    knowledge: {
      enabled: false,
      requireVersionHash: false,
      onMissingEvidence: 'honest_gap',
    },
    degradation: {
      triggerOnPeakQps: true,
      fallbackStrategy: 'fast_tool_route',
    },
    routing: {
      keywords: [
        '半日探店',
        '探店动线',
        '动线',
        '多站行程',
        '先喝咖啡',
        '聚餐动线',
        '探店路线',
      ],
      priority: 95,
      estimatedCostUsd: 0.02,
    },
    groundedOutputTool: ITINERARY_TOOL,
    outputSchema: z.union([itineraryCardSchema, fastResultSchema]),
    systemPrompt: [
      PROMPT_MARKER,
      'Call dining_itinerary_compose with {}. The tool determines the requested stages, checks Java store hours and prices, computes walking-line distances and budgets, and retrieves historical WeKnora evidence.',
      'Then submit the business card object returned by the tool exactly as received through submit_structured_result. Never recalculate, invent missing evidence, or claim current queue lengths.',
    ].join('\n'),
    fastPath: {
      toolName: ITINERARY_TOOL,
      buildArguments: () => ({}),
      summarize: (output) => itineraryCardSchema.parse(output).summary,
    },
  };
}

type Stage = {
  label: string;
  visitMinutes: number;
  searches: readonly { typeId: string; keyword?: string }[];
};

type Option = {
  stage: Stage;
  shop: Shop;
  coordinates: Coordinates;
  price: number;
  hours: 'open' | 'unknown';
};

type ScoredPath = {
  stops: readonly Option[];
  distance: number;
  price: number;
  unknownHours: number;
};

const bands = [
  { match: /下午|咖啡|茶饮/u, label: '下午茶', at: 14 * 60 },
  {
    match: /晚餐|晚饭|傍晚|晚上|火锅|烧烤|正餐/u,
    label: '晚餐',
    at: 18 * 60 + 30,
  },
  { match: /夜宵|小酒馆|酒吧|精酿|甜品|凌晨/u, label: '夜间探店', at: 21 * 60 },
  { match: /午餐|午饭|中午|午市/u, label: '午餐', at: 12 * 60 },
  { match: /早餐|早上|早饭|上午/u, label: '上午探店', at: 9 * 60 },
] as const;

function parseStages(input: string): Stage[] {
  const pieces = input
    .split(/[+＋、，,；;。]|然后|接着|最后|再去/u)
    .map((piece) => piece.trim())
    .filter(Boolean);
  const stages: Stage[] = [];
  for (const piece of pieces) {
    const band = bands.find(({ match }) => match.test(piece));
    if (band === undefined) continue;
    const exact = /(?<!\d)([01]?\d|2[0-3])(?:[:点时])([0-5]\d)?(?:分)?/u.exec(
      piece,
    );
    const hour = exact === null ? undefined : Number(exact[1]);
    const pm = /下午|晚上|晚餐|傍晚|夜宵/u.test(piece);
    let visit =
      hour === undefined
        ? band.at
        : (pm && hour < 12 ? hour + 12 : hour) * 60 + Number(exact?.[2] ?? 0);
    const previous = stages.at(-1);
    if (previous !== undefined && visit <= previous.visitMinutes) {
      if (visit < 5 * 60 && previous.visitMinutes >= 18 * 60) visit += 1_440;
      else if (exact === null) visit = previous.visitMinutes + 90;
      else continue;
    }
    if (visit >= 2_880) continue;
    const queries: Array<Stage['searches'][number]> = [];
    const category = /咖啡|茶饮|火锅|烧烤|日料|寿司|甜品/u.exec(piece)?.[0];
    if (category !== undefined)
      queries.push({ typeId: '1', keyword: category });
    if (/小酒馆|酒吧|精酿/u.test(piece)) queries.push({ typeId: '8' });
    if (queries.length === 0) queries.push({ typeId: '1' });
    stages.push({
      label: category ?? band.label,
      visitMinutes: visit,
      searches: queries,
    });
    if (stages.length === 4) break;
  }
  return stages;
}

export function createDiningItineraryTool(
  deps: DiningReadDeps,
): ToolDefinition {
  return defineTool({
    name: ITINERARY_TOOL,
    description:
      'Read Java shop coordinates, prices, hours and vouchers, then assemble the route and evidence.',
    permission: 'read',
    requiresAuth: true,
    inputSchema: z.object({}).strict(),
    async execute(_input, context) {
      const input = context.runInput?.input ?? '';
      const degraded = context.runInput?.degraded === true;
      const parsed = parseDiningInput(input).constraints;
      const groupBudget = /(?:总预算|全桌预算|合计预算)\s*(\d{1,5})/u.exec(
        input.normalize('NFKC'),
      )?.[1];
      const groupBudgetCents =
        groupBudget === undefined ? null : Number(groupBudget) * 100;
      const explicitPerPerson = /(?:人均|每人|每个人)\s*(\d{1,5})/u.exec(
        input.normalize('NFKC'),
      )?.[1];
      const budgetPerPersonCents =
        groupBudgetCents === null
          ? parsed.budgetPerPersonCents
          : Math.min(
              Math.floor(groupBudgetCents / parsed.partySize),
              explicitPerPerson === undefined
                ? Infinity
                : Number(explicitPerPerson) * 100,
            );
      const location = diningLocation(context.runInput?.metadata, parsed.area);
      const requested = parseStages(input);
      const stages =
        requested.length === 0
          ? [
              {
                label: '附近餐饮',
                visitMinutes: 12 * 60,
                searches: [{ typeId: '1' }],
              },
            ]
          : requested;
      const activeStages = degraded ? stages.slice(0, 1) : stages;
      const gaps = new Set<string>();
      if (degraded)
        gaps.add('高峰降级，仅校验首段附近门店，完整动线和后续路段未计算。');
      if (requested.length === 0)
        gaps.add('未识别明确阶段，先给出附近午餐备选。');
      if (budgetPerPersonCents === null)
        gaps.add('未指定人均总预算，已列出已选门店的人均合计。');
      if (parsed.dietary.length > 0)
        gaps.add('动线未核验门店饮食禁忌，暂不推荐餐饮门店。');
      if (parsed.whenText !== null || /周[一二三四五六日天]|周末/u.test(input))
        gaps.add('营业时间为门店常规时段，特定日期的临时调整需要确认。');

      const groups = await Promise.all(
        activeStages.map(async (stage): Promise<Option[]> => {
          if (parsed.dietary.length > 0) return [];
          const rows = await Promise.all(
            stage.searches.map((search) =>
              searchShops(deps.bridge, context, location, {
                ...search,
                size: 8,
              }),
            ),
          );
          if (rows.some((row) => row === null))
            gaps.add(stage.label + '的部分 Java 门店搜索不可用。');
          const unique = new Map(
            rows.flatMap((row) => row ?? []).map((shop) => [shop.id, shop]),
          );
          return [...unique.values()]
            .flatMap((shop): Option[] => {
              const price = priceOf(shop);
              const hours = openAt(shop.openHours, stage.visitMinutes % 1_440);
              if (
                !validCoordinates(shop) ||
                price === null ||
                hours === 'closed'
              )
                return [];
              const coordinates = { x: shop.x, y: shop.y };
              return [{ stage, shop, coordinates, price, hours }];
            })
            .sort(
              (a, b) =>
                Number(a.hours === 'unknown') - Number(b.hours === 'unknown') ||
                (location.source === 'provided' || location.area === null
                  ? distanceMeters(location, a.coordinates) -
                    distanceMeters(location, b.coordinates)
                  : 0) ||
                b.shop.score - a.shop.score ||
                a.price - b.price ||
                a.shop.id.localeCompare(b.shop.id),
            )
            .slice(0, 4);
        }),
      );
      if (
        groupBudgetCents !== null &&
        parsed.unresolved.some((item) => item.startsWith('未识别人数'))
      ) {
        gaps.add('未确认聚餐人数，桌均预算暂按 2 人折算。');
      }
      const chosen = choosePath(groups, budgetPerPersonCents);
      for (const stage of activeStages) {
        if (!chosen.stops.some((stop) => stop.stage === stage)) {
          gaps.add(
            stage.label +
              '没有同时符合营业时间、人均预算和可用坐标的未重复门店。',
          );
        }
      }
      const voted = new Map(
        activeStages.map((stage, index) => {
          const primary = chosen.stops.find((option) => option.stage === stage);
          const alternate = groups[index]?.find((option) => {
            const newTotal =
              chosen.price - (primary?.price ?? 0) + option.price;
            return (
              !chosen.stops.some((stop) => stop.shop.id === option.shop.id) &&
              (budgetPerPersonCents === null ||
                newTotal <= budgetPerPersonCents)
            );
          });
          return [
            stage,
            [primary, alternate].filter((option) => option !== undefined),
          ];
        }),
      );
      const now = (deps.clock ?? (() => new Date()))();
      const descriptions = await Promise.all(
        [...voted.values()].flat().map(async (option) => {
          const [vouchers, evidence] = await Promise.all([
            shopVouchers(deps.bridge, context, option.shop.id),
            degraded
              ? undefined
              : shopEvidence(
                  deps.knowledge,
                  option.shop.id,
                  '探店口碑 排队 等位 服务 踩雷',
                ),
          ]);
          const offer = bestVoucher(option.shop, vouchers ?? [], now);
          const finalPrice = offer?.quote.finalPerPersonCents ?? option.price;
          const historicalQueue =
            evidence?.dimensions.some((dimension) =>
              /^(?:queue|queue_risk|queue_wait)$/u.test(dimension),
            ) === true;
          const evidenceGaps = [
            ...(!evidence?.hash ? ['缺少可引用的 WeKnora 口碑版本。'] : []),
            ...(option.hours === 'unknown'
              ? ['门店营业时间格式未知，请确认到店时是否营业。']
              : []),
            ...(vouchers === null ? ['未能核验本店优惠券。'] : []),
            ...(offer === undefined
              ? []
              : ['券按查询时的在售规则估算，到店日期的可用性需确认。']),
            ...(historicalQueue
              ? ['排队提示来自历史评价，实时等位情况未知。']
              : ['没有实时等位数据。']),
          ];
          return {
            option,
            finalPrice,
            evidence,
            historicalQueue,
            evidenceGaps,
          };
        }),
      );
      const descriptionByOption = new Map(
        descriptions.map((item) => [item.option, item]),
      );
      const stops = chosen.stops.map((option, index) => {
        const details = descriptionByOption.get(option);
        const previous = chosen.stops[index - 1];
        const evidenceGaps = details?.evidenceGaps ?? [];
        for (const gap of evidenceGaps) gaps.add(gap);
        return {
          stage: option.stage.label,
          visitMinutes: option.stage.visitMinutes,
          shopId: option.shop.id,
          name: option.shop.name,
          coordinates: option.coordinates,
          distanceFromPreviousMeters:
            previous === undefined
              ? null
              : distanceMeters(previous.coordinates, option.coordinates),
          listPricePerPersonCents: option.price,
          finalPricePerPersonCents: details?.finalPrice ?? option.price,
          hours: option.hours,
          evidenceHash: details?.evidence?.hash ?? null,
          evidenceSourceIds: details?.evidence?.sourceIds ?? [],
          historicalQueueMention: details?.historicalQueue ?? false,
          evidenceGaps,
        };
      });
      const voteOptions = descriptions.map(
        ({ option, finalPrice, historicalQueue, evidenceGaps }) => ({
          stage: option.stage.label,
          shopId: option.shop.id,
          label: option.shop.name,
          listPricePerPersonCents: option.price,
          finalPricePerPersonCents: finalPrice,
          savingsPerPersonCents: option.price - finalPrice,
          pros: [
            'Java 门店评分 ' + (option.shop.score / 10).toFixed(1) + ' 分。',
          ],
          cons: historicalQueue
            ? ['历史评价提到排队。']
            : evidenceGaps.slice(0, 2),
          evidenceGaps,
        }),
      );
      const estimatedTotalPerPersonCents = stops.reduce(
        (sum, stop) => sum + stop.finalPricePerPersonCents,
        0,
      );
      const card = itineraryCardSchema.parse({
        kind: 'dining_itinerary_card',
        sceneId: ITINERARY_SCENE_ID,
        location,
        degraded,
        partySize: parsed.partySize,
        requestedStageCount: stages.length,
        stops,
        totalDistanceMeters: chosen.distance,
        listTotalPerPersonCents: chosen.price,
        estimatedTotalPerPersonCents,
        budgetPerPersonCents,
        groupBudgetCents,
        estimatedPartyTotalCents:
          estimatedTotalPerPersonCents * parsed.partySize,
        voteOptions,
        evidenceGaps: [...gaps].slice(0, 20),
        summary:
          stops.length === 0
            ? '没有找到可以核验的动线门店。'
            : (degraded ? '高峰模式提供' : '已规划') +
              stops.length +
              '站，店间直线总距离 ' +
              chosen.distance +
              ' 米。',
      });
      return { content: JSON.stringify(card), data: card };
    },
  });
}

function choosePath(
  groups: readonly (readonly Option[])[],
  budget: number | null,
): ScoredPath {
  const empty: ScoredPath = {
    stops: [],
    distance: 0,
    price: 0,
    unknownHours: 0,
  };
  function visit(index: number, path: ScoredPath): ScoredPath {
    const group = groups[index];
    if (group === undefined) return path;
    let best = visit(index + 1, path);
    for (const option of group) {
      const price = path.price + option.price;
      if (
        (budget !== null && price > budget) ||
        path.stops.some((stop) => stop.shop.id === option.shop.id)
      )
        continue;
      const last = path.stops.at(-1);
      const attempt = visit(index + 1, {
        stops: [...path.stops, option],
        distance:
          path.distance +
          (last === undefined
            ? 0
            : distanceMeters(last.coordinates, option.coordinates)),
        price,
        unknownHours: path.unknownHours + (option.hours === 'unknown' ? 1 : 0),
      });
      const preference =
        best.stops.length - attempt.stops.length ||
        attempt.unknownHours - best.unknownHours ||
        attempt.distance - best.distance ||
        attempt.price - best.price;
      if (preference < 0) best = attempt;
    }
    return best;
  }
  return visit(0, empty);
}

const toolCallId = '00000000-0000-4000-8000-000000000261';
const submitCallId = '00000000-0000-4000-8000-000000000262';

export function createDiningItineraryDeterministicRule(): DeterministicMockRule {
  return {
    when: (request) => request.systemPrompt?.includes(PROMPT_MARKER) === true,
    respond(request) {
      const toolResult = request.messages.find(
        (message) => message.role === 'tool' && message.name === ITINERARY_TOOL,
      );
      if (toolResult?.role !== 'tool') {
        return {
          toolCalls: [{ id: toolCallId, name: ITINERARY_TOOL, arguments: {} }],
        };
      }
      if (toolResult.isError === true) return { text: '动线门店读取失败。' };
      const card = itineraryCardSchema.parse(JSON.parse(toolResult.content));
      return {
        toolCalls: [
          {
            id: submitCallId,
            name: 'submit_structured_result',
            arguments: card,
          },
        ],
      };
    },
  };
}

import type { SessionTurnSummary } from '@dianping/ai-core';
import { z } from 'zod';

import {
  diningConstraintsSchema,
  diningDietaryConstraintSchema,
  type DiningConstraints,
  type DiningDietaryConstraint,
  type DiningStagedStatement,
  type ParsedDiningInput,
} from './schema.js';

const PARTY_FRIENDS_PATTERN =
  /(\d{1,2})\s*个\s*(?:朋友|同事|同学)|(?:我|俺)\s*和\s*(\d{1,2})\s*个/;
const PARTY_PATTERN = /(\d{1,2})\s*(?:个人|人|位)(?!民)/;
const BUDGET_PATTERN =
  /(?:人均|每人|每个人)\s*(\d{1,5})\s*(?:元|块|以内|内)?|(?:预算)\s*(?:人均)?\s*(\d{1,5})/;
const AREA_PATTERN = /(?:在|去|到)\s*([^\s，,。；;]{2,16})/;
const WHEN_PATTERN =
  /周[一二三四五六日天](?:晚上|晚|中午|下午|早上|早)?(?:\s*\d{1,2}\s*点)?|(?:晚上|晚|中午|下午|早上|早)\s*\d{1,2}\s*点/;
const PARKING_PATTERN = /好停车|要停车|需要停车|有车位|停车方便|开车去|停车/;
const AVOID_MARKETING_PATTERN =
  /避开[^。；;]{0,16}(?:网红|营销)|(?:网红|营销)[^。；;]{0,16}(?:避开|不要|别去)|拒绝网红|不要网红|不选网红/;

const ALLERGEN_TERMS = [
  '海鲜',
  '花生',
  '坚果',
  '牛奶',
  '乳制品',
  '鸡蛋',
  '小麦',
  '麸质',
  '大豆',
  '芒果',
  '虾',
  '蟹',
  '贝类',
  '鱼',
  '酒精',
  '香菜',
  '葱',
  '蒜',
] as const;

const TABOO_TERMS = [
  '辣',
  '香菜',
  '葱',
  '蒜',
  '牛羊肉',
  '内脏',
  '生食',
  '海鲜',
  '花生',
  '鸡蛋',
  '牛奶',
  '麸质',
  '酒精',
] as const;

const CUISINE_TERMS = [
  '火锅',
  '日料',
  '寿司',
  '烧烤',
  '烤肉',
  '川菜',
  '粤菜',
  '本帮菜',
  '西餐',
  '咖啡',
  '面馆',
] as const;

const KNOWN_AREAS = [
  '陆家嘴',
  '静安寺',
  '人民广场',
  '徐家汇',
  '五角场',
  '新天地',
  '西湖',
  '武林广场',
  '滨江',
  '拱宸桥',
  '运河上街',
] as const;

const DIMENSION_PATTERNS: ReadonlyArray<{
  readonly dimension: string;
  readonly pattern: RegExp;
}> = [
  { dimension: 'parking', pattern: PARKING_PATTERN },
  { dimension: 'queue', pattern: /排队|等位|人多|高峰|翻台/ },
  { dimension: 'service', pattern: /服务|态度|店员/ },
  { dimension: 'marketing', pattern: /网红|营销|刷单|推广|探店/ },
  { dimension: 'taste', pattern: /好吃|口味|菜品|招牌|口碑|评价|探店/ },
];

const FIRST_PERSON_PATTERN = /(?:我|我们|本人|自己)[^，,。；;]{0,6}$/;
const COMPANION_PATTERN = /(?:朋友|同事|同学|有人|家人|对象)[^，,。；;]{0,6}$/;

const diningSessionSlotSchema = z.object({
  partySize: z.number().int().min(1).max(20).optional(),
  area: z.string().min(1).max(128).optional(),
  whenText: z.string().min(1).max(64).optional(),
  budgetPerPersonCents: z.number().int().nonnegative().optional(),
  cuisineKeyword: z.string().min(1).max(32).optional(),
  parkingRequired: z.boolean().optional(),
  avoidMarketingHype: z.boolean().optional(),
  dietary: z.array(z.string()).max(12).optional(),
});

/**
 * Deterministically extracts the constraints this scene is allowed to enforce
 * without a model. Anything the parser cannot establish is surfaced as an
 * unresolved assumption instead of being invented later.
 */
export function parseDiningInput(
  rawInput: string,
  previousSlots?: SessionTurnSummary['slots'],
): ParsedDiningInput {
  const input = rawInput.trim();
  const inherited = diningSessionSlotSchema.parse(previousSlots ?? {});
  const currentParty = parsePartySize(input);
  const party = currentParty.assumed && inherited.partySize !== undefined
    ? { size: inherited.partySize, assumed: false, reason: '' }
    : currentParty;
  const budgetPerPersonCents = parseBudget(input) ?? inherited.budgetPerPersonCents ?? null;
  const area = parseArea(input) ?? inherited.area ?? null;
  const whenText = matchFirst(WHEN_PATTERN, input) ?? inherited.whenText ?? null;
  const cuisineKeyword = parseCuisineKeyword(input) ?? inherited.cuisineKeyword ?? null;
  const wantsParking = PARKING_PATTERN.test(input);
  const parkingRequired = previousSlots === undefined
    ? wantsParking
    : !/不(?:用|需要|考虑)停车/u.test(input) && (wantsParking || inherited.parkingRequired === true);
  const currentDietary = [...parseAllergies(input), ...parseTaboos(input)].filter(uniqueDietary);
  const priorDietary = (inherited.dietary ?? []).flatMap((slot) => {
    const [kind, source, term] = slot.split(':');
    const parsed = diningDietaryConstraintSchema.safeParse({
      kind, source, term,
      verification: source === 'user' ? 'explicit_user' : 'explicit_companion',
    });
    return parsed.success && parsed.data.source !== 'memory' ? [parsed.data] : [];
  });
  const allDietary = [...currentDietary, ...priorDietary].filter(uniqueDietary);
  const dietary = allDietary.slice(0, 12);
  const explicitSelfStatements = buildSelfStatements(currentDietary.slice(0, 12), input);

  const requestedDimensions = new Set<string>();
  for (const rule of DIMENSION_PATTERNS) {
    if (rule.pattern.test(input)) requestedDimensions.add(rule.dimension);
  }
  if (cuisineKeyword !== null) requestedDimensions.add('taste');
  if (parkingRequired) requestedDimensions.add('parking');
  if (dietary.some((item) => item.kind === 'allergy')) {
    requestedDimensions.add('allergy');
  }

  const unresolved: string[] = [];
  if (party.assumed) unresolved.push(party.reason);
  if (area === null) unresolved.push('未识别具体商圈，按关键词与人均筛选');
  if (budgetPerPersonCents === null) {
    unresolved.push('未识别人均预算，未做预算上限排除');
  }
  if (whenText !== null) {
    unresolved.push('到店时段未与门店营业时间做机器核验');
  }
  if (allDietary.length > dietary.length) {
    unresolved.push('饮食约束超过 12 项，仅保留前 12 项');
  }

  const constraints: DiningConstraints = diningConstraintsSchema.parse({
    partySize: party.size,
    area,
    whenText,
    budgetPerPersonCents,
    parkingRequired,
    avoidMarketingHype: AVOID_MARKETING_PATTERN.test(input) || inherited.avoidMarketingHype === true,
    cuisineKeyword,
    dietary,
    requestedDimensions: [...requestedDimensions].sort().slice(0, 12),
    unresolved: unresolved.slice(0, 12),
  });

  return { constraints, explicitSelfStatements };
}

function parsePartySize(input: string): {
  size: number;
  assumed: boolean;
  reason: string;
} {
  const friends = PARTY_FRIENDS_PATTERN.exec(input);
  if (friends !== null) {
    const explicit = Number(friends[1] ?? friends[2] ?? '0');
    if (Number.isInteger(explicit) && explicit > 0 && explicit < 20) {
      return {
        size: explicit + 1,
        assumed: false,
        reason: '',
      };
    }
  }
  const party = PARTY_PATTERN.exec(input);
  if (party !== null) {
    const size = Number(party[1]);
    if (Number.isInteger(size) && size > 0 && size <= 20) {
      return { size, assumed: false, reason: '' };
    }
  }
  return {
    size: 2,
    assumed: true,
    reason: '未识别人数，按 2 人估算',
  };
}

function parseBudget(input: string): number | null {
  const match = BUDGET_PATTERN.exec(input);
  if (match === null) return null;
  const yuan = Number(match[1] ?? match[2]);
  if (!Number.isInteger(yuan) || yuan < 0) return null;
  return yuan * 100;
}

function parseCuisineKeyword(input: string): string | null {
  const positiveSeafood =
    /(?:想吃|要吃|来点|找(?:个|家)?|吃顿)[^，,。；;]{0,8}海鲜|海鲜(?:餐|店|馆|大餐)/u;
  if (
    positiveSeafood.test(input) &&
    !/海鲜\s*过敏|不吃\s*海鲜|忌口[^。；;]{0,8}海鲜/u.test(input)
  ) {
    return '海鲜';
  }
  if (/素食(?:餐厅|馆|店)/u.test(input)) return '素食';
  return matchFirstTerm(CUISINE_TERMS, input);
}

function parseArea(input: string): string | null {
  const known = matchFirstTerm(KNOWN_AREAS, input);
  if (known !== null) return known;
  const match = AREA_PATTERN.exec(input);
  if (match === null) return null;
  const candidate = (match[1] ?? '')
    .replace(/(?:附近|周边|商圈|一带|吃饭|聚餐|吃|玩)$/u, '')
    .trim();
  return candidate.length >= 2 ? candidate.slice(0, 128) : null;
}

function parseAllergies(input: string): DiningDietaryConstraint[] {
  const found: DiningDietaryConstraint[] = [];
  for (const term of ALLERGEN_TERMS) {
    const pattern = new RegExp(`${escapeRegExp(term)}\\s*过敏`, 'gu');
    for (const match of input.matchAll(pattern)) {
      if (match.index === undefined) continue;
      found.push(dietaryOf('allergy', term, input, match.index));
    }
  }

  const generic = /([一-龥]{2,4})\s*过敏/gu;
  for (const match of input.matchAll(generic)) {
    if (match.index === undefined) continue;
    const term = cleanTerm(match[1] ?? '');
    if (term === null) continue;
    if (ALLERGEN_TERMS.some((known) => term.includes(known))) continue;
    found.push(dietaryOf('allergy', term, input, match.index));
  }
  return found;
}

function parseTaboos(input: string): DiningDietaryConstraint[] {
  const found: DiningDietaryConstraint[] = [];
  for (const term of TABOO_TERMS) {
    const pattern = new RegExp(`不吃\\s*${escapeRegExp(term)}`, 'gu');
    for (const match of input.matchAll(pattern)) {
      if (match.index === undefined) continue;
      found.push(dietaryOf('dietary_taboo', term, input, match.index));
    }
  }

  const avoidList = /忌口\s*[:：]?\s*([^。；;\n]{1,40})/gu;
  for (const match of input.matchAll(avoidList)) {
    if (match.index === undefined) continue;
    const chunk = match[1] ?? '';
    for (const rawTerm of chunk.split(/[、,，/和及]/u)) {
      const term = cleanTerm(rawTerm);
      if (term === null) continue;
      found.push(dietaryOf('dietary_taboo', term, input, match.index));
    }
  }

  const vegetarian = /(?:我|我们|本人|自己)?\s*(?:吃素|素食)/u.exec(input);
  if (vegetarian !== null) {
    found.push(
      dietaryOf('dietary_taboo', '素食', input, vegetarian.index ?? 0),
    );
  }
  return found;
}

function dietaryOf(
  kind: 'allergy' | 'dietary_taboo',
  term: string,
  input: string,
  matchIndex: number,
): DiningDietaryConstraint {
  const context = input.slice(Math.max(0, matchIndex - 12), matchIndex);
  if (COMPANION_PATTERN.test(context)) {
    return {
      kind,
      term,
      source: 'companion',
      verification: 'explicit_companion',
    };
  }
  if (FIRST_PERSON_PATTERN.test(context)) {
    return {
      kind,
      term,
      source: 'user',
      verification: 'explicit_user',
    };
  }
  return {
    kind,
    term,
    source: 'companion',
    verification: 'explicit_companion',
  };
}

function buildSelfStatements(
  dietary: readonly DiningDietaryConstraint[],
  input: string,
): DiningStagedStatement[] {
  const statements: DiningStagedStatement[] = [];
  const seen = new Set<string>();
  for (const item of dietary) {
    if (item.source !== 'user') continue;
    const factKey =
      item.kind === 'allergy'
        ? `dining.allergy.${item.term}`
        : `dining.taboo.${item.term}`;
    if (seen.has(factKey)) continue;
    seen.add(factKey);
    const statement = explicitStatementFor(item, input);
    if (statement === null) continue;
    statements.push(statement);
  }
  return statements;
}

function explicitStatementFor(
  item: DiningDietaryConstraint,
  input: string,
): DiningStagedStatement | null {
  const termPattern = escapeRegExp(item.term);
  const between = '(?:(?!朋友|同事|同学|家人|对象)[^，,。；;]){0,6}?';
  const template =
    item.kind === 'allergy'
      ? new RegExp(`(?:我|我们|本人|自己)${between}${termPattern}\\s*过敏`, 'u')
      : new RegExp(
          `(?:我|我们|本人|自己)${between}不吃\\s*${termPattern}`,
          'u',
        );
  if (!template.test(input)) return null;

  if (item.kind === 'allergy') {
    return {
      kind: 'allergy',
      term: item.term,
      factKey: `dining.allergy.${item.term}`,
      content: `用户对${item.term}过敏`,
      tags: ['allergy'],
    };
  }
  return {
    kind: 'dietary_taboo',
    term: item.term,
    factKey: `dining.taboo.${item.term}`,
    content: item.term === '素食' ? '用户吃素' : `用户不吃${item.term}`,
    tags: ['dietary_taboo'],
  };
}

function uniqueDietary(
  value: DiningDietaryConstraint,
  index: number,
  array: readonly DiningDietaryConstraint[],
): boolean {
  return (
    array.findIndex(
      (other) => other.kind === value.kind && other.term === value.term,
    ) === index
  );
}

function matchFirst(pattern: RegExp, input: string): string | null {
  const match = pattern.exec(input);
  return match === null ? null : match[0].trim();
}

function matchFirstTerm(
  terms: readonly string[],
  input: string,
): string | null {
  let best: { index: number; term: string } | null = null;
  for (const term of terms) {
    const index = input.indexOf(term);
    if (index < 0) continue;
    if (best === null || index < best.index) best = { index, term };
  }
  return best?.term ?? null;
}

function cleanTerm(value: string): string | null {
  const term = value
    .replace(
      /^(?:我|我们|本人|自己|他|她|对|吃|有|这个|那个|朋友|同事|同学|家里|忌口)+/u,
      '',
    )
    .replace(/(?:过敏|的|了|啊|呢|吧).*$/u, '')
    .trim();
  if (term.length === 0 || term.length > 8) return null;
  return term;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

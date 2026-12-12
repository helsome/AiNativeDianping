import type { SessionTurnSummary } from '@dianping/ai-core';
import { z } from 'zod';

import { cuisinePreferences } from '../lbs-quick-find/intent.js';
import { extractDiningArea } from '../lbs-quick-find/area.js';

import {
  diningConstraintsSchema,
  diningDietaryConstraintSchema,
  type DiningConstraints,
  type DiningDietaryConstraint,
  type DiningStagedStatement,
  type ParsedDiningInput,
} from './schema.js';

const PARTY_FRIENDS_PATTERN =
  /(?:我|俺)\s*(?:和|跟|带着?)\s*(\d{1,2})\s*个?\s*(?:朋友|同事|同学|人)/u;
const PARTY_PATTERN = /(?<!\d)(\d{1,2})\s*(?:个人|人|位|个(?:朋友|同事|同学))(?!民|均)/u;
const BUDGET_PATTERN =
  /((?:人均|每人|每个人)(?:预算)?|预算(?:人均|每人)?|总预算|一共(?:预算)?|总共|合计)\s*(?:为|是|不超过|最多|不超|控制在|大概|大约|约|[:：])?\s*(\d{1,5})(?:\.(\d{1,2}))?(?![\d.]|\s*个?人)/gu;
const WHEN_PATTERN =
  /(?:周[一二三四五六日天末]|今天|明天|后天|今晚|明晚|今早|明早)(?:晚上|晚|中午|下午|早上|早)?(?:\s*\d{1,2}\s*点)?|(?:晚上|晚|中午|下午|早上|早)\s*\d{1,2}\s*点/;
const PARKING_PATTERN = /停车|车位|泊车|开车去/;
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
  totalBudgetCents: z.number().int().nonnegative().optional(),
  cuisineKeyword: z.string().min(1).max(32).optional(),
  excludedCuisines: z.array(z.string().min(1).max(32)).max(12).optional(),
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
  const input = rawInput.normalize('NFKC').trim();
  const inherited = diningSessionSlotSchema.parse(previousSlots ?? {});
  const numericInput = normalizeQuantities(input);
  const currentParty = parsePartySize(numericInput);
  const party = currentParty.assumed && inherited.partySize !== undefined
    ? { size: inherited.partySize, assumed: false, reason: '' }
    : currentParty;
  const budget = parseBudget(numericInput, party.assumed ? undefined : party.size, inherited);
  const { budgetPerPersonCents } = budget;
  const area = parseArea(input) ?? inherited.area ?? null;
  const whenText = matchFirst(WHEN_PATTERN, input) ?? inherited.whenText ?? null;
  const { keyword: cuisineKeyword, excluded } = parseCuisine(input, inherited.cuisineKeyword);
  for (const term of inherited.excludedCuisines ?? []) {
    if (term !== cuisineKeyword) excluded.add(term);
  }
  const parkingPreference = /不(?:用|需要|考虑)(?:停车|车位|泊车)/u.test(input)
    ? false
    : PARKING_PATTERN.test(input) ? true : inherited.parkingRequired;
  const parkingRequired = parkingPreference === true;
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
    if (rule.dimension !== 'parking' && rule.pattern.test(input)) requestedDimensions.add(rule.dimension);
  }
  if (cuisineKeyword !== null) requestedDimensions.add('taste');
  if (parkingRequired) requestedDimensions.add('parking');
  if (dietary.some((item) => item.kind === 'allergy')) {
    requestedDimensions.add('allergy');
  }

  const unresolved: string[] = [];
  if (party.assumed) unresolved.push(party.reason);
  if (area === null) unresolved.push('未识别具体商圈，按关键词与人均筛选');
  if (parkingPreference === undefined) unresolved.push('未确认是否需要停车');
  if (budgetPerPersonCents === null) {
    unresolved.push(budget.totalBudgetCents === undefined
      ? '未识别人均预算，未做预算上限排除'
      : '已记录总预算，待确认人数后计算人均上限');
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
    ...budget,
    parkingRequired,
    ...(parkingPreference === undefined ? {} : { parkingPreference }),
    avoidMarketingHype: AVOID_MARKETING_PATTERN.test(input) || inherited.avoidMarketingHype === true,
    cuisineKeyword,
    ...(excluded.size ? { excludedCuisines: [...excluded].slice(0, 12) } : {}),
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
    const explicit = Number(friends[1]);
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

// This copy only feeds the party and money parsers. Skip weekdays next to party numbers.
function normalizeQuantities(input: string): string {
  const digits = '零一二三四五六七八九';
  const units: Record<string, number> = { 十: 10, 百: 100, 千: 1000, 万: 10000 };
  return input.replace(/(?<!周|星期)[零〇一二两三四五六七八九十百千万]+(?!共)/gu, (text) => {
    let value = 0;
    let digit = 0;
    for (const ch of text.replaceAll('两', '二').replaceAll('〇', '零')) {
      const unit = units[ch];
      if (unit !== undefined) {
        value += (digit || 1) * unit;
        digit = 0;
      } else {
        digit = digit * 10 + digits.indexOf(ch);
      }
    }
    return String(value + digit);
  });
}

function parseBudget(
  input: string,
  partySize: number | undefined,
  inherited: z.output<typeof diningSessionSlotSchema>,
) {
  let totalBudgetCents: number | undefined;
  let explicitPerPersonCents: number | undefined;
  for (const [, unit, whole, fraction] of input.matchAll(BUDGET_PATTERN)) {
    const cents = Number(whole) * 100 + Number((fraction ?? '').padEnd(2, '0'));
    if (/人均|每人|每个人/u.test(unit ?? '')) explicitPerPersonCents = cents;
    else totalBudgetCents = cents;
  }
  if (totalBudgetCents === undefined && explicitPerPersonCents === undefined) {
    totalBudgetCents = inherited.totalBudgetCents;
    explicitPerPersonCents = inherited.budgetPerPersonCents;
  }
  const share = totalBudgetCents !== undefined && partySize !== undefined
    ? Math.floor(totalBudgetCents / partySize)
    : undefined;
  return {
    ...(totalBudgetCents === undefined ? {} : { totalBudgetCents }),
    ...(explicitPerPersonCents === undefined ? {} : { explicitPerPersonCents }),
    budgetPerPersonCents: share === undefined ? explicitPerPersonCents ?? null
      : Math.min(share, explicitPerPersonCents ?? share),
  };
}

function parseCuisine(input: string, previous?: string) {
  const preferences = cuisinePreferences(input);
  const { excluded } = preferences;
  let keyword = preferences.keyword;
  if (/海鲜\s*过敏|不(?:想|要)?吃\s*海鲜|忌口[^。；;]{0,8}海鲜/u.test(input)) {
    excluded.add('海鲜');
  } else if (/(?:想吃|要吃|来点|找(?:个|家)?|吃顿)[^，,。；;]{0,8}海鲜|海鲜(?:餐|店|馆|大餐)/u.test(input)) {
    keyword ??= '海鲜';
  }
  if (/素食(?:餐厅|馆|店)/u.test(input)) keyword ??= '素食';
  keyword ??= previous;
  return { keyword: keyword && !excluded.has(keyword) ? keyword : null, excluded };
}

function parseArea(input: string): string | null {
  return extractDiningArea(input, KNOWN_AREAS) ?? null;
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

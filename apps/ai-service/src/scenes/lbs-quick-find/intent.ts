// A cuisine keyword alone can be served by Java. A party, shared budget or
// dietary constraint must survive routing, even if several GEO keywords match.
const GROUP = /(?:[0-9零〇一二两三四五六七八九十]+\s*(?:个?人(?!均|民)|位|个(?:同事|朋友|同学))|聚餐|组局|请客|多人|算券|券后|总预算|一共预算|忌口|过敏|吃素|素食|不吃(?:辣|海鲜|香菜)|停车|车位|避开网红)/u;

export function diningIntent(input: string): string | undefined {
  return GROUP.exec(input.normalize('NFKC'))?.[0];
}

const CUISINES = /火锅|咖啡|杭帮菜|烤肉|寿司|日料|川菜|粤菜|面馆|面条|烧烤|甜品|精酿|本帮菜|西餐/gu;
const NEGATION = /(?:不想|不要|不爱|不喜欢|不能|不|别|拒绝|避开|排除|除了?)\s*(?:再|去)?(?:吃|喝|选|去|考虑|推荐|找)?(?:一家|家|个)?\s*$/u;

export function cuisinePreferences(input: string) {
  let keyword: string | undefined;
  const excluded = new Set<string>();
  for (const match of input.matchAll(CUISINES)) {
    const term = match[0] === '面条' ? '面馆' : match[0];
    if (NEGATION.test(input.slice(0, match.index)) || /^过敏/u.test(input.slice(match.index + match[0].length))) {
      excluded.add(term);
    } else {
      keyword ??= term;
    }
  }
  return { keyword, excluded };
}

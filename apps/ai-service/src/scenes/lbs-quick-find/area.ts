import { cuisinePreferences } from './intent.js';

const EXPLICIT_AREA =
  /(?:到|在|想去|去)\s*([\p{L}\p{N}·／/（）()\-]{2,30}?)(?=附近|周边|一带|商圈|找|吃|聚餐|喝|逛|住|人均|[，,。；;！？!?、\s]|$)/u;
const NEARBY_AREA =
  /(?:^|[，,。；;！？!?、\s])([\p{L}\p{N}·／/（）()\-]{2,30}?)(?=附近|周边|一带|商圈)/u;
const BARE_LANDMARK =
  /(?:^|[，,。；;！？!?、\s])([\p{L}\p{N}·]{2,24}?(?:银泰|大悦城|购物中心|广场|公园|中心))(?=人均|附近|周边|一带|商圈|找|吃|喝|[，,。；;！？!?、\s]|$)/u;
const NOT_AN_AREA =
  /^(?:帮我|请|给我|找|想找|想吃|我想|推荐|查|搜索|就近|附近|周边|一家|个|哪里|这|那|吃|喝|停车|好停车|评分|火锅|咖啡|日料|晚饭|午饭|夜宵)|(?:地方|哪个|什么|怎么|想要|预算)/u;

export function extractDiningArea(
  text: string,
  known: readonly string[] = [],
): string | undefined {
  const input = text.normalize('NFKC').trim();
  for (const raw of [
    EXPLICIT_AREA.exec(input)?.[1],
    BARE_LANDMARK.exec(input)?.[1],
    NEARBY_AREA.exec(input)?.[1],
  ]) {
    if (raw === undefined) continue;
    const candidate = raw
      .replace(/^(?:(?:帮我|请|给我)?(?:想找|找|搜索|在|去))\s*/u, '')
      .replace(/(?:附近|周边|一带|商圈)$/u, '');
    if (candidate.length < 2 || NOT_AN_AREA.test(candidate)) continue;
    if (cuisinePreferences(candidate).keyword !== undefined) continue;
    const suffix = known.find((area) => candidate.endsWith(area));
    if (suffix !== undefined) return suffix;
    if (!/(?:点|元|今晚|周末|哪里|哪吃|几个|[0-9一二三四五六七八九十两]+个?[人位]|^(?:我|公司|家|学校)(?:的)?$)/u.test(candidate)) {
      return candidate;
    }
  }
  return known.find((area) => input.includes(area));
}

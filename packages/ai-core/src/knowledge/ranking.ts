const concepts = [
  ['停车', '车位', '泊车'],
  ['带小孩', '带孩子', '带娃', '亲子', '儿童餐椅', '宝宝椅', '儿童椅'],
  ['排队', '排号', '等位'],
] as const;

export function evidenceScore(query: string, content: string): number {
  const tokens = query
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
  if (tokens.length === 0) return 0;
  const haystack = content.toLowerCase();
  let score = 0;
  for (const token of tokens) {
    if (haystack.includes(token)) {
      score += 1;
      continue;
    }
    // A topic match can retrieve a negative review. Only the original source
    // can say whether an amenity actually exists.
    const requested = concepts.filter((group) =>
      group.some((word) => token.includes(word)),
    );
    if (requested.length === 0) continue;
    const matched = requested.filter((group) =>
      group.some((word) => haystack.includes(word)),
    );
    score += (0.75 * matched.length) / requested.length;
  }
  return score / tokens.length;
}

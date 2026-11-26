function tokenize(text: string): readonly string[] {
  return text
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((token) => token.length > 0);
}

/**
 * Deterministic lexical score used by the local Mem0 fallback. Real Mem0 uses
 * embeddings; the fallback only needs stable ordering for offline evaluation.
 */
export function lexicalScore(query: string, content: string): number {
  const tokens = tokenize(query);
  if (tokens.length === 0) return 0;
  const haystack = content.toLowerCase();
  let matches = 0;
  for (const token of tokens) {
    if (haystack.includes(token)) matches += 1;
  }
  return matches / tokens.length;
}

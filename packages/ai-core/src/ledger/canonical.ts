/**
 * Deterministic JSON for identity comparisons. Object keys are sorted
 * recursively, arrays keep their order, and Date values become ISO strings.
 */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(canonicalize(value));
}

function canonicalize(value: unknown): unknown {
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map((item) => canonicalize(item));
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(record).sort()) {
      const nested = canonicalize(record[key]);
      if (nested !== undefined) sorted[key] = nested;
    }
    return sorted;
  }
  if (
    value === undefined ||
    typeof value === 'function' ||
    typeof value === 'symbol'
  ) {
    return undefined;
  }
  if (typeof value === 'bigint') return value.toString();
  return value;
}

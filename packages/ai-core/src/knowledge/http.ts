export interface KnowledgeFetchResponseLike {
  readonly ok: boolean;
  readonly status: number;
  json(): Promise<unknown>;
}

export interface KnowledgeFetchInitLike {
  readonly method?: string;
  readonly headers?: Record<string, string>;
  readonly body?: string;
}

export type KnowledgeFetchLike = (
  input: string,
  init?: KnowledgeFetchInitLike,
) => Promise<KnowledgeFetchResponseLike>;

export function resolveKnowledgeFetch(
  fetchImpl?: KnowledgeFetchLike,
): KnowledgeFetchLike {
  if (fetchImpl) return fetchImpl;
  const candidate = (globalThis as { fetch?: KnowledgeFetchLike }).fetch;
  if (!candidate) {
    throw new Error('global fetch is not available in this runtime');
  }
  return candidate;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

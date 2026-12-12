import { uuidSchema } from '@dianping/contracts';
import { z } from 'zod';

const STORAGE_PREFIX = 'dp_recent_runs_v2:';
const LEGACY_STORAGE_KEY = 'dp_recent_runs_v1';
const MAX_RECENT_RUNS = 8;

const recentRunSchema = z.object({
  runId: uuidSchema,
  sceneId: z.string().optional(),
  label: z.string(),
  source: z.enum(['consumer', 'merchant', 'comparison']),
  recordedAt: z.string(),
});

export type RecentRunEntry = z.infer<typeof recentRunSchema>;

function keyForUser(userId: string): string {
  return `${STORAGE_PREFIX}${userId}`;
}

export function loadRecentRuns(
  userId?: string | null,
): RecentRunEntry[] {
  if (typeof window === 'undefined' || !userId) return [];
  try {
    const raw = window.sessionStorage.getItem(keyForUser(userId));
    if (!raw) return [];
    const parsed = z.array(recentRunSchema).safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : [];
  } catch {
    return [];
  }
}

export function recordRecentRun(
  userId: string | null | undefined,
  entry: Omit<RecentRunEntry, 'recordedAt'>,
): RecentRunEntry[] {
  if (typeof window === 'undefined' || !userId) return [];
  if (!uuidSchema.safeParse(entry.runId).success) return loadRecentRuns(userId);
  const nextItem: RecentRunEntry = {
    ...entry,
    recordedAt: new Date().toISOString(),
  };
  const existing = loadRecentRuns(userId).filter(
    (item) => item.runId !== entry.runId,
  );
  const next = [nextItem, ...existing].slice(0, MAX_RECENT_RUNS);
  try {
    window.sessionStorage.setItem(keyForUser(userId), JSON.stringify(next));
  } catch {
    // Ignore private-browsing storage quota errors
  }
  return next;
}

export function restoreRecentRuns(
  userId: string | null | undefined,
  entries: RecentRunEntry[],
): RecentRunEntry[] {
  if (typeof window === 'undefined' || !userId) return [];
  const next = entries.slice(0, MAX_RECENT_RUNS);
  try {
    window.sessionStorage.setItem(keyForUser(userId), JSON.stringify(next));
  } catch {
    // Ignore storage restrictions
  }
  return next;
}

export function clearRecentRuns(userId?: string | null): void {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.removeItem(LEGACY_STORAGE_KEY);
    if (userId) {
      window.sessionStorage.removeItem(keyForUser(userId));
      return;
    }
    const keys: string[] = [];
    for (let i = 0; i < window.sessionStorage.length; i++) {
      const k = window.sessionStorage.key(i);
      if (k && k.startsWith(STORAGE_PREFIX)) keys.push(k);
    }
    for (const k of keys) window.sessionStorage.removeItem(k);
  } catch {
    // Ignore storage restrictions
  }
}

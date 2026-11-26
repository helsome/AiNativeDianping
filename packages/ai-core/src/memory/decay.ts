import { isDecayingMemory, isLockedMemory } from './tags.js';
import type { MemoryTag } from './types.js';

export const DAY_MS = 86_400_000;
export const DEFAULT_DECAY_DAYS = 7;

export function isMemoryExpired(
  tags: readonly MemoryTag[],
  observedAt: string,
  now: Date,
  decayDays: number = DEFAULT_DECAY_DAYS,
): boolean {
  if (isLockedMemory(tags)) return false;
  if (!isDecayingMemory(tags)) return false;
  const observed = Date.parse(observedAt);
  if (Number.isNaN(observed)) return false;
  return now.getTime() - observed >= decayDays * DAY_MS;
}

export function memoryDecayFactor(
  tags: readonly MemoryTag[],
  observedAt: string,
  now: Date,
  decayDays: number = DEFAULT_DECAY_DAYS,
): number {
  if (isLockedMemory(tags) || !isDecayingMemory(tags)) return 1;
  const observed = Date.parse(observedAt);
  if (Number.isNaN(observed)) return 0;
  const age = Math.max(0, now.getTime() - observed);
  return Math.exp(-age / (decayDays * DAY_MS));
}

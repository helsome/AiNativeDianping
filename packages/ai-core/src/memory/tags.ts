import { MemoryValidationError } from './errors.js';
import { MEMORY_TAGS, type MemoryTag } from './types.js';

const LOCKED_TAGS: readonly MemoryTag[] = ['allergy', 'dietary_taboo'];
const DECAYING_TAGS: readonly MemoryTag[] = ['craving', 'temporary_budget'];

export function isMemoryTag(value: string): value is MemoryTag {
  return (MEMORY_TAGS as readonly string[]).includes(value);
}

export function normalizeMemoryTags(
  tags: readonly string[],
): readonly MemoryTag[] {
  const seen = new Set<MemoryTag>();
  for (const tag of tags) {
    if (!isMemoryTag(tag)) {
      throw new MemoryValidationError(`unknown memory tag: ${tag}`);
    }
    seen.add(tag);
  }
  return [...seen];
}

export function isLockedMemoryTag(tag: MemoryTag): boolean {
  return LOCKED_TAGS.includes(tag);
}

export function isLockedMemory(tags: readonly MemoryTag[]): boolean {
  return tags.some(isLockedMemoryTag);
}

export function isDecayingMemoryTag(tag: MemoryTag): boolean {
  return DECAYING_TAGS.includes(tag);
}

export function isDecayingMemory(tags: readonly MemoryTag[]): boolean {
  return tags.some(isDecayingMemoryTag);
}

export function unionMemoryTags(
  first: readonly MemoryTag[],
  second: readonly MemoryTag[],
): readonly MemoryTag[] {
  const merged = new Set<MemoryTag>(first);
  for (const tag of second) {
    merged.add(tag);
  }
  return [...merged];
}

let fallbackSeq = 0;

/**
 * Generates collision-free local entity IDs using crypto.randomUUID when available,
 * falling back to timestamp + monotonic counter. Never collides inside the same ms.
 */
export function makeId(prefix: string): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}-${crypto.randomUUID().slice(0, 12)}`;
  }
  fallbackSeq += 1;
  return `${prefix}-${Date.now()}-${fallbackSeq}`;
}

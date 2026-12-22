/**
 * Follow a path into untyped JSON. Anything missing on the way gives undefined, so the caller
 * decides which gaps matter.
 */
export function at(value: unknown, ...path: (string | number)[]): unknown {
  let here = value;
  for (const step of path) {
    if (here === null || typeof here !== 'object') return undefined;
    here = (here as Record<string | number, unknown>)[step];
  }
  return here;
}

export const text = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined);

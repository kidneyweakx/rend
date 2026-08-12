// The four JSON-LD shape helpers that more than one reader needs.
//
// They live here rather than in `outbox.ts` because `attachments.ts` needs them
// too and `outbox.ts` imports *it* — putting them in either would be an import
// cycle. Nothing domain-specific belongs in this file: it only knows that
// ActivityPub lets any value be a scalar, an array, or an object with `href`.

export function asArray(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  return value === undefined || value === null ? [] : [value];
}

export function typeOf(value: { type?: unknown }): string[] {
  return asArray(value.type).filter((entry): entry is string => typeof entry === 'string');
}

export function firstString(value: unknown): string | null {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) {
    for (const entry of value) {
      const found = firstString(entry);
      if (found) return found;
    }
    return null;
  }
  if (typeof value === 'object' && value !== null) {
    const href = (value as { href?: unknown }).href;
    return typeof href === 'string' ? href : null;
  }
  return null;
}

export function safeUrl(value: string): URL | null {
  try {
    return new URL(value);
  } catch {
    return null;
  }
}

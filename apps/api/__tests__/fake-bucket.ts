// A tiny in-memory stand-in for the R2 binding.
//
// Only the operations xrend actually uses, and only the parts of their
// contracts it depends on: `list` returns keys in lexicographic order (which is
// what the whole key layout leans on) and `include: ['customMetadata']` returns
// the metadata.

interface StoredObject {
  body: string;
  customMetadata?: Record<string, string>;
}

export function createFakeBucket(): R2Bucket & { size: () => number } {
  const objects = new Map<string, StoredObject>();

  const bucket = {
    async put(key: string, value: string, options?: R2PutOptions) {
      objects.set(key, {
        body: typeof value === 'string' ? value : String(value),
        customMetadata: options?.customMetadata as Record<string, string> | undefined,
      });
      return null;
    },

    async get(key: string) {
      const object = objects.get(key);
      if (!object) return null;
      return {
        key,
        json: async () => JSON.parse(object.body) as unknown,
        text: async () => object.body,
        customMetadata: object.customMetadata,
      };
    },

    // Existence without the body. The subscription check uses it because the
    // objects it asks about are zero-byte by design — the key *is* the fact.
    async head(key: string) {
      const object = objects.get(key);
      return object ? { key, customMetadata: object.customMetadata } : null;
    },

    async delete(keys: string | string[]) {
      for (const key of Array.isArray(keys) ? keys : [keys]) objects.delete(key);
    },

    async list(options?: R2ListOptions) {
      const prefix = options?.prefix ?? '';
      const after = options?.cursor;
      const matched = [...objects.entries()]
        .filter(([key]) => key.startsWith(prefix))
        .filter(([key]) => !after || key > after)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([key, object]) => ({ key, customMetadata: object.customMetadata }));
      const limit = Math.min(1000, Math.max(1, options?.limit ?? 1000));
      const page = matched.slice(0, limit);
      const truncated = matched.length > page.length;

      return {
        objects: page,
        truncated,
        cursor: truncated ? page.at(-1)?.key : undefined,
        delimitedPrefixes: [],
      };
    },

    size: () => objects.size,
  };

  return bucket as unknown as R2Bucket & { size: () => number };
}

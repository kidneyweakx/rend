// A tiny in-memory stand-in for the R2 binding.
//
// Only the four operations xrend actually uses, and only the parts of their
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

    async delete(keys: string | string[]) {
      for (const key of Array.isArray(keys) ? keys : [keys]) objects.delete(key);
    },

    async list(options?: R2ListOptions) {
      const prefix = options?.prefix ?? '';
      const matched = [...objects.entries()]
        .filter(([key]) => key.startsWith(prefix))
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([key, object]) => ({ key, customMetadata: object.customMetadata }));

      return { objects: matched, truncated: false as const, delimitedPrefixes: [] };
    },

    size: () => objects.size,
  };

  return bucket as unknown as R2Bucket & { size: () => number };
}

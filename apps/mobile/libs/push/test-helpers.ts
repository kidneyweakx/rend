// Fixtures for the push tests. Not a test file itself; nothing here runs in
// production.

/** A plain in-memory stand-in for the `xrend.prefs` MMKV instance. */
export function memoryStore() {
  const map = new Map<string, string>();
  return {
    map,
    getString: (key: string) => map.get(key),
    set: (key: string, value: string) => void map.set(key, value),
    remove: (key: string) => map.delete(key),
  };
}

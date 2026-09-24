import { describe, expect, test } from 'bun:test';
import {
  DEVICE_SOURCES_MAX,
  addDeviceSourceSync,
  deviceSourcesKey,
  readDeviceSourcesSync,
  readFetchModeSync,
  removeDeviceSourceSync,
  writeFetchModeSync,
  type SyncKeyValueStore,
} from './device-sources';

function createStore(): SyncKeyValueStore & { values: Map<string, string> } {
  const values = new Map<string, string>();
  return {
    values,
    getString: (key) => values.get(key),
    set: (key, value) => void values.set(key, value),
    remove: (key) => values.delete(key),
  };
}

const A = 'account:u_a';
const B = 'account:u_b';

describe('device sources', () => {
  test('a list belongs to one profile', () => {
    const store = createStore();
    addDeviceSourceSync(store, A, { source: { kind: 'tag', host: 'klog.tw', tag: '貓' }, category: 'cat_calories' });
    expect(readDeviceSourcesSync(store, A)).toHaveLength(1);
    expect(readDeviceSourcesSync(store, B)).toEqual([]);
  });

  test('refuses a duplicate and a list past the cap', () => {
    const store = createStore();
    const source = { kind: 'tag' as const, host: 'klog.tw', tag: '貓' };
    expect(addDeviceSourceSync(store, A, { source, category: 'soft_daily' }).ok).toBe(true);
    const again = addDeviceSourceSync(store, A, { source, category: 'soft_daily' });
    expect(again.ok ? null : again.reason).toBe('duplicate');

    for (let index = 1; index < DEVICE_SOURCES_MAX; index += 1) {
      addDeviceSourceSync(store, A, {
        source: { kind: 'actor', host: 'matters.town', user: `u${index}` },
        category: 'soft_daily',
      });
    }
    const full = addDeviceSourceSync(store, A, {
      source: { kind: 'actor', host: 'matters.town', user: 'one-more' },
      category: 'soft_daily',
    });
    expect(full.ok ? null : full.reason).toBe('full');
  });

  test('a malformed stored list reads as empty rather than throwing', () => {
    const store = createStore();
    store.set(deviceSourcesKey(A), '{not json');
    expect(readDeviceSourcesSync(store, A)).toEqual([]);
  });

  test('remove drops exactly one', () => {
    const store = createStore();
    const added = addDeviceSourceSync(store, A, {
      source: { kind: 'tag', host: 'klog.tw', tag: '貓' },
      category: 'soft_daily',
    });
    if (!added.ok) throw new Error('expected add');
    expect(removeDeviceSourceSync(store, A, added.source.id)).toEqual([]);
  });

  test('a guest always fetches on the device, whatever was stored', () => {
    const store = createStore();
    writeFetchModeSync(store, 'guest:x', 'server');
    expect(readFetchModeSync(store, 'guest:x', { signedIn: false })).toBe('device');
    expect(readFetchModeSync(store, A, { signedIn: true })).toBe('device');
    writeFetchModeSync(store, A, 'server');
    expect(readFetchModeSync(store, A, { signedIn: true })).toBe('server');
  });
});

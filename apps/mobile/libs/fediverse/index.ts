// Device fetching: the phone reading its own fediverse sources.
//
// App code imports from here. Tests import the individual modules, because the
// runner and hooks reach MMKV and SQLite, which do not load under `bun test`.

export {
  DEVICE_POST_ID_PREFIX,
  isDeviceFetchedPost,
  readDeviceSourcePosts,
  type DeviceSourceState,
} from './device-fetch';
export {
  DEVICE_SOURCES_MAX,
  addDeviceSourceSync,
  clearDeviceSourcesSync,
  readDeviceSourcesSync,
  type DeviceSource,
  type FetchMode,
} from './device-sources';
export { probeOnDevice, type DeviceProbe } from './probe';
export { useDeviceSourceStates, useDeviceSources, useFetchMode } from './react';
export { importProbeRead, onDeviceFetch, syncDeviceSources } from './runner';
export { avoidAuthorSync } from './avoid-author';

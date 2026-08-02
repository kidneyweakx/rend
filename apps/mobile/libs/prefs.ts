// Small preferences that do not belong to the theme or the language.
//
// Each one is a hook over MMKV's own change listener, so a toggle in Settings
// repaints the feed without a context provider in between (rule 10: no new
// top-level Context for two-screen state).

import { useMMKVBoolean } from 'react-native-mmkv';
import { prefs } from './storage';
import { PREF_KEYS } from './storage/keys';

/** Settings → 總是顯示原文: show every post's pre-softening text without long-pressing. */
export function useShowOriginals(): [boolean, (next: boolean) => void] {
  const [value, setValue] = useMMKVBoolean(PREF_KEYS.showOriginals, prefs);
  return [value ?? false, setValue];
}

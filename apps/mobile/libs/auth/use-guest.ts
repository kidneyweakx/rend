import { useMMKVBoolean } from 'react-native-mmkv';
import { prefs } from '../storage';
import { PREF_KEYS } from '../storage/keys';

/**
 * Whether this device is browsing without an account.
 *
 * Same shape and the same reason as `useSession()`: MMKV's own listener rather
 * than a Context, and a synchronous first read so the root layout picks between
 * the app and the sign-in screen during its own render (rule 10).
 *
 * A guest is not a weaker account. Nothing was created, no token exists, and
 * every write path checks this before it checks anything else — see
 * `useCanWrite()`.
 */
export function useGuest(): boolean {
  const [guest] = useMMKVBoolean(PREF_KEYS.guest, prefs);
  return guest === true;
}

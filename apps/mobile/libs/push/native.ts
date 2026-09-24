// The native edge of OS info alerts (§15.3): expo-notifications, MMKV, SQLite
// and the API, wired into the pure decisions in `registration.ts` and
// `wake.ts`. Kept apart from those for the usual reason — this file cannot be
// loaded by `bun test`.
//
// Nothing here runs at onboarding. The OS permission is asked for in exactly
// one place, `enableOsAlertPermission()`, which the topping sheet calls when
// someone turns on an OS alert while the OS has never been asked.

import * as Notifications from "expo-notifications";
import Constants from "expo-constants";
import { router } from "expo-router";
import { useEffect, useRef } from "react";
import { AppState, Linking, Platform } from "react-native";
import { useMMKVString } from "react-native-mmkv";
import {
  ACCOUNT_PROFILE_PREFIX,
  accountProfileKey,
  clearProfileViewports,
  localProfileKey,
  openAlgorithmDatabase,
} from "../algorithm";
import type { NewInboxItem } from "../algorithm/inbox";
import {
  hasOsAlertSubscription,
  readInfoSubscriptions,
} from "../algorithm/info-subscriptions";
import { CANDIDATE_WINDOW_MS } from "../algorithm/retention";
import { clearSession } from "../api/session";
import {
  fetchCandidates,
  registerPushDevice,
  setPushDeviceWake,
  unregisterPushDevice,
} from "../api/xrend";
import { readCupsSync } from "../cups/store";
import { patchProfileViewportsSync } from "../cups/viewport";
import { createCandidateSync } from "../feed/candidate-sync";
import { shareProfileFlight } from "../feed/profile-flight";
import { readLanguageSync, translate } from "../i18n";
import { onInfoSubscriptionsChanged, runInboxBackfill } from "../inbox/react";
import { prefs, viewport } from "../storage";
import {
  createPushRegistrar,
  switchNamespaceAfterUnregister,
} from "./registration";
import {
  PUSH_PERMISSION_KEY,
  PUSH_SERVER_ABSENT_KEY,
  clearPushProfileSync,
  isPushServerAbsentSync,
  readPushPermissionSync,
  readPushRegistrationSync,
  readQuietHoursSync,
  writePushPermissionSync,
  type PushPermission,
} from "./store";
import {
  alertBody,
  alertLabel,
  inboxAlertData,
  inboxRouteForAlert,
  type WakeDependencies,
  type WakeSyncStatus,
} from "./wake";

const isAccountProfile = (profileKey: string) =>
  profileKey.startsWith(ACCOUNT_PROFILE_PREFIX);

/** Android 8+ needs a channel before anything shows; iOS ignores it. */
const ALERT_CHANNEL_ID = "info-alerts";

// No banner while the app is on screen: the bell already says it, and a wake
// that lands in the foreground schedules nothing anyway (`isForeground`).
Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowBanner: false,
    shouldShowList: true,
    shouldPlaySound: false,
    shouldSetBadge: false,
  }),
});

/* ── permission ─────────────────────────────────────────────────────────────── */

function toPermission(status: Notifications.NotificationPermissionsStatus): PushPermission {
  if (
    status.granted ||
    status.ios?.status === Notifications.IosAuthorizationStatus.PROVISIONAL
  ) {
    return "granted";
  }
  return status.status === "denied" ? "denied" : "undetermined";
}

/** Ask the OS what it currently allows (never prompts) and mirror it for frame 1. */
export async function readOsPermission(): Promise<PushPermission> {
  try {
    const permission = toPermission(await Notifications.getPermissionsAsync());
    writePushPermissionSync(prefs, permission);
    return permission;
  } catch {
    return readPushPermissionSync(prefs);
  }
}

async function ensureAlertChannel(): Promise<void> {
  if (Platform.OS !== "android") return;
  await Notifications.setNotificationChannelAsync(ALERT_CHANNEL_ID, {
    name: translate(readLanguageSync(), "push.channel.name"),
    importance: Notifications.AndroidImportance.DEFAULT,
  });
}

/**
 * The only permission prompt in the app (§15.3 「權限只在使用者明確開啟第一個
 * OS 資訊提醒時請求」). Prompts only while the OS has never been asked; after a
 * refusal the OS will not show it again, and the caller points at Settings.
 */
export async function enableOsAlertPermission(): Promise<PushPermission> {
  const current = await readOsPermission();
  if (current !== "undetermined") return current;
  try {
    await ensureAlertChannel();
    const answer = toPermission(
      await Notifications.requestPermissionsAsync({
        ios: { allowAlert: true, allowBadge: false, allowSound: false },
      }),
    );
    writePushPermissionSync(prefs, answer);
    return answer;
  } catch {
    return readOsPermission();
  }
}

export function openOsNotificationSettings(): void {
  void Linking.openSettings().catch(() => undefined);
}

/* ── registration ───────────────────────────────────────────────────────────── */

async function expoPushToken(): Promise<string | null> {
  const projectId =
    (Constants.expoConfig?.extra?.eas as { projectId?: string } | undefined)?.projectId ??
    Constants.easConfig?.projectId;
  try {
    const { data } = await Notifications.getExpoPushTokenAsync(
      projectId ? { projectId } : undefined,
    );
    return data;
  } catch {
    // Simulators, missing APNs entitlement, no network to Expo — no token is
    // an honest "cannot be woken", never a reason to fake one.
    return null;
  }
}

export const pushRegistrar = createPushRegistrar({
  api: {
    register: (token, wakeEnabled) => registerPushDevice({ token, wakeEnabled }),
    setWake: (token, enabled) => setPushDeviceWake({ token, enabled }),
    unregister: async (token) => {
      await unregisterPushDevice({ token });
    },
  },
  store: prefs,
  isAccountProfile,
  getToken: expoPushToken,
  permission: readOsPermission,
  wantsAlerts: async (profileKey) =>
    hasOsAlertSubscription(await openAlgorithmDatabase(), profileKey),
  now: Date.now,
});

// A bell turned off, an OS alert flipped, a topping pruned: the server's wake
// switch follows. Reconcile only calls the network when the answer changed.
onInfoSubscriptionsChanged((profileKey) => {
  void pushRegistrar.reconcile(profileKey);
});

/** Launches in which this profile already refreshed its registration. */
const refreshedThisLaunch = new Set<string>();

/**
 * Follow the session, next to RevenueCat's identity in the root layout: on
 * sign-in, and whenever the app comes back to the front (the permission may
 * have changed in iOS Settings meanwhile), make the wake switch match.
 */
export function usePushLifecycle(userId: string | null): void {
  useEffect(() => {
    if (!userId) return;
    const profileKey = accountProfileKey(userId);
    if (!refreshedThisLaunch.has(profileKey)) {
      refreshedThisLaunch.add(profileKey);
      void pushRegistrar.reconcile(profileKey, { refresh: true });
    }
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") void pushRegistrar.reconcile(profileKey);
    });
    return () => subscription.remove();
  }, [userId]);
}

/**
 * Sign out, in §15.3's order: unregister this profile's token while its
 * session can still authenticate the call, clear alerts about it off the lock
 * screen, and only then switch the local namespace.
 */
export async function signOutWithPush(): Promise<void> {
  const profileKey = localProfileKey(prefs);
  refreshedThisLaunch.delete(profileKey);
  await switchNamespaceAfterUnregister({
    unregister: () => pushRegistrar.unregister(profileKey),
    dismissAlerts: () => Notifications.dismissAllNotificationsAsync(),
    switchNamespace: clearSession,
  });
}

/**
 * Account deletion, before its namespace switch. The server deleted
 * `push_devices` first thing, so there is nothing to call — only this device's
 * record of it to drop, and the alerts about the account to clear.
 */
export async function forgetPushForDeletedProfile(profileKey: string): Promise<void> {
  refreshedThisLaunch.delete(profileKey);
  pushRegistrar.forget(profileKey);
  clearPushProfileSync(prefs, profileKey);
  await Notifications.dismissAllNotificationsAsync().catch(() => undefined);
}

/* ── reactive state for screens ─────────────────────────────────────────────── */

export interface PushUiState {
  /** The instance 404'd `/v1/push` recently: no OS-alert UI at all. */
  absent: boolean;
  permission: PushPermission;
}

/** Synchronous on first paint (MMKV mirrors), refreshed as the answers change. */
export function usePushUiState(): PushUiState {
  const [absentRaw] = useMMKVString(PUSH_SERVER_ABSENT_KEY, prefs);
  const [permissionRaw] = useMMKVString(PUSH_PERMISSION_KEY, prefs);
  useEffect(() => {
    void readOsPermission();
  }, []);
  return {
    // Read through the store helper so the TTL is applied in one place.
    absent: absentRaw !== undefined && isPushServerAbsentSync(prefs, Date.now()),
    permission:
      permissionRaw === "granted" || permissionRaw === "denied"
        ? permissionRaw
        : "undetermined",
  };
}

/* ── the wake ───────────────────────────────────────────────────────────────── */

/**
 * One bounded candidate sync for `profileKey`, joined to any sync already in
 * flight for it (§6.3). The same coordinator the feed uses, with the same
 * `requirePolicySync` a foreground refresh sends — so invalidations land before
 * anything can be alerted about.
 */
async function runWakeSync(profileKey: string): Promise<WakeSyncStatus> {
  const cups = readCupsSync(prefs, profileKey);
  const cup = cups.cups.find((candidate) => candidate.id === cups.activeCupId) ?? cups.cups[0];
  if (!cup) return "failed";
  const db = await openAlgorithmDatabase();
  const coordinator = shareProfileFlight(
    profileKey,
    createCandidateSync({
      db,
      fetchCandidates,
      profileKey,
      cupId: cup.id,
      windowMs: CANDIDATE_WINDOW_MS,
      isProfileCurrent: () => localProfileKey(prefs) === profileKey,
    }),
  );
  const result = await coordinator.sync({ requirePolicySync: true });
  if (result.status === "stale") return "stale";
  if (result.status === "skipped") return "ok";
  if (result.status !== "success") return "failed";
  // What the feed does after its own sync, so a post withdrawn by this sync
  // is not on screen the next time the app opens.
  if (result.data.invalidations.resetReservoir) {
    clearProfileViewports(viewport, profileKey);
  } else {
    patchProfileViewportsSync(viewport, profileKey, result.data.invalidations);
  }
  return "ok";
}

async function notifyInboxItem(item: NewInboxItem, profileKey: string): Promise<void> {
  const language = readLanguageSync();
  const subscriptions = await readInfoSubscriptions(await openAlgorithmDatabase(), profileKey);
  const label = alertLabel(item, subscriptions);
  await ensureAlertChannel().catch(() => undefined);
  await Notifications.scheduleNotificationAsync({
    content: {
      title: label
        ? translate(language, "push.alert.title", { label })
        : translate(language, "push.alert.titleFallback"),
      body: alertBody(item.post.text),
      data: inboxAlertData(item.post.id, profileKey),
    },
    trigger: Platform.OS === "android" ? { channelId: ALERT_CHANNEL_ID } : null,
  });
}

export const wakeDependencies: WakeDependencies = {
  currentProfileKey: () => localProfileKey(prefs),
  isAccountProfile,
  readRegistration: (profileKey) => readPushRegistrationSync(prefs, profileKey),
  sync: runWakeSync,
  backfillInbox: () => runInboxBackfill(),
  readInfoSubscriptions: async (profileKey) =>
    readInfoSubscriptions(await openAlgorithmDatabase(), profileKey),
  isForeground: () => AppState.currentState === "active",
  permissionGranted: async () => (await readOsPermission()) === "granted",
  readQuietHours: (profileKey) => readQuietHoursSync(prefs, profileKey),
  now: () => new Date(),
  notify: notifyInboxItem,
};

/* ── tapping an alert ───────────────────────────────────────────────────────── */

/**
 * A tapped alert opens its inbox item — including on a cold start from the
 * lock screen, which is what `useLastNotificationResponse` covers. Each
 * response is handled once, and one raised for another profile opens nothing.
 */
export function useInboxAlertRouting(): void {
  const response = Notifications.useLastNotificationResponse();
  const handled = useRef<string | null>(null);
  useEffect(() => {
    if (!response) return;
    if (response.actionIdentifier !== Notifications.DEFAULT_ACTION_IDENTIFIER) return;
    const id = response.notification.request.identifier;
    if (handled.current === id) return;
    handled.current = id;
    const postId = inboxRouteForAlert(
      response.notification.request.content.data,
      localProfileKey(prefs),
    );
    void Notifications.clearLastNotificationResponseAsync().catch(() => undefined);
    if (postId) router.push({ pathname: "/inbox/[postId]", params: { postId } });
  }, [response]);
}

// The device-token lifecycle (§15.3): register, flip the wake switch,
// unregister before the local namespace changes hands.
//
// The server's half is `apps/api/src/routes/push.ts`. What the two agree on:
//
//   PUT  /v1/push/device             { token, wakeEnabled } → { generation, wakeEnabled }
//   PUT  /v1/push/device/wake        { token, enabled }     → same, or 404 = register again
//   POST /v1/push/device/unregister  { token }              → { removed }
//
// and the whole group 404s when the instance sends no wakes. A 404 from
// *register* is therefore "this feature does not exist here": the OS-alert
// switches hide, and the Info Inbox carries on exactly as before. A 404 from the
// wake switch is ambiguous (unregistered token, or no feature), so it is
// answered by registering again and letting *that* answer decide.
//
// What decides whether this device wants waking is local: at least one info
// subscription with `osAlertEnabled`, and the OS permission granted. Neither
// the toppings nor their labels go anywhere — the server gets a boolean.
//
// Signed-in only. A guest profile never registers (§15.3.1), so a guest never
// has a generation for a wake to match.
//
// Dependencies are injected so the lifecycle — including the order of
// unregister and namespace switch — runs under `bun test`.

import type { PushDeviceResponse } from "@repo/core";
import type { SyncKeyValueStore } from "../cups/store";
import {
  clearPushRegistrationSync,
  clearPushServerAbsentSync,
  isPushServerAbsentSync,
  markPushServerAbsentSync,
  readPushRegistrationSync,
  writePushRegistrationSync,
  type PushPermission,
} from "./store";

export interface PushApi {
  /** `null` ⇒ 404: the instance has no push. Throws on anything else. */
  register(token: string, wakeEnabled: boolean): Promise<PushDeviceResponse | null>;
  /** `null` ⇒ 404: not registered to this account (or no push at all). */
  setWake(token: string, enabled: boolean): Promise<PushDeviceResponse | null>;
  unregister(token: string): Promise<void>;
}

export interface PushRegistrarDependencies {
  api: PushApi;
  store: SyncKeyValueStore;
  isAccountProfile(profileKey: string): boolean;
  /** The Expo push token. Only called once permission is granted. */
  getToken(): Promise<string | null>;
  permission(): Promise<PushPermission>;
  /** Does any info subscription in this profile have its OS alert on? */
  wantsAlerts(profileKey: string): Promise<boolean>;
  now(): number;
}

export type ReconcileOutcome =
  | "guest"
  | "absent"
  | "idle"
  | "unchanged"
  | "registered"
  | "wake_updated"
  | "no_token"
  | "failed";

export interface ReconcileOptions {
  /**
   * Re-register even if nothing looks different. Once per launch: it refreshes
   * a rotated token and revives one the server disabled after an Expo
   * `DeviceNotRegistered`, and it is idempotent for the same account.
   */
  refresh?: boolean;
}

export interface PushRegistrar {
  /** Make the server's wake switch match what this profile wants. Never throws. */
  reconcile(profileKey: string, options?: ReconcileOptions): Promise<ReconcileOutcome>;
  /**
   * Logout / account switch, step one of two: tell the server to stop waking
   * this device for `profileKey`, then forget the registration locally. Best
   * effort on the network — offline must not trap someone in an account — but
   * the local record goes regardless, so a late wake finds no generation to
   * match and is dropped.
   */
  unregister(profileKey: string): Promise<void>;
  /** Account deletion: the server already dropped the row; only forget it here. */
  forget(profileKey: string): void;
}

export function createPushRegistrar(deps: PushRegistrarDependencies): PushRegistrar {
  // Serialised: a toggle racing a session change must not interleave into
  // "registered, then unregistered, then written back".
  let queue: Promise<unknown> = Promise.resolve();
  const enqueue = <T>(step: () => Promise<T>): Promise<T> => {
    const run = queue.then(step);
    queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  };

  async function register(
    profileKey: string,
    token: string,
    wakeEnabled: boolean,
  ): Promise<ReconcileOutcome> {
    const response = await deps.api.register(token, wakeEnabled);
    if (!response) {
      markPushServerAbsentSync(deps.store, deps.now());
      clearPushRegistrationSync(deps.store, profileKey);
      return "absent";
    }
    clearPushServerAbsentSync(deps.store);
    writePushRegistrationSync(deps.store, profileKey, {
      token,
      generation: response.generation,
      wakeEnabled: response.wakeEnabled,
      registeredAt: deps.now(),
    });
    return "registered";
  }

  async function reconcile(
    profileKey: string,
    options: ReconcileOptions,
  ): Promise<ReconcileOutcome> {
    if (!deps.isAccountProfile(profileKey)) return "guest";
    if (isPushServerAbsentSync(deps.store, deps.now())) return "absent";

    const permission = await deps.permission();
    const wanted = permission === "granted" && (await deps.wantsAlerts(profileKey));
    const existing = readPushRegistrationSync(deps.store, profileKey);

    if (!wanted) {
      if (!existing) return "idle";
      if (!existing.wakeEnabled) return "unchanged";
      // Keep the registration (and its generation) — only the switch goes off.
      const response = await deps.api.setWake(existing.token, false);
      if (!response) {
        // Not registered here any more; nothing is waking us for this account.
        clearPushRegistrationSync(deps.store, profileKey);
        return "wake_updated";
      }
      writePushRegistrationSync(deps.store, profileKey, {
        ...existing,
        generation: response.generation,
        wakeEnabled: response.wakeEnabled,
      });
      return "wake_updated";
    }

    const token = await deps.getToken();
    if (!token) return "no_token";

    if (!existing || existing.token !== token || options.refresh) {
      return register(profileKey, token, true);
    }
    if (existing.wakeEnabled) return "unchanged";

    const response = await deps.api.setWake(token, true);
    if (!response) return register(profileKey, token, true);
    writePushRegistrationSync(deps.store, profileKey, {
      ...existing,
      generation: response.generation,
      wakeEnabled: response.wakeEnabled,
    });
    return "wake_updated";
  }

  return {
    reconcile(profileKey, options = {}) {
      return enqueue(() => reconcile(profileKey, options)).catch(() => "failed" as const);
    },

    unregister(profileKey) {
      return enqueue(async () => {
        const existing = readPushRegistrationSync(deps.store, profileKey);
        if (!existing) return;
        try {
          await deps.api.unregister(existing.token);
        } catch {
          // Offline or already gone. The generation below is what protects
          // the next account: without it, no wake for this one can validate.
        } finally {
          clearPushRegistrationSync(deps.store, profileKey);
        }
      });
    },

    forget(profileKey) {
      clearPushRegistrationSync(deps.store, profileKey);
    },
  };
}

export interface NamespaceSwitchSteps {
  /** Unregister the outgoing profile's token (needs its still-valid session). */
  unregister(): Promise<void>;
  /** Dismiss alerts already on screen — they are about the outgoing profile. */
  dismissAlerts(): Promise<void>;
  /** The local switch itself: clear the session, which changes `localProfileKey`. */
  switchNamespace(): void;
  /** Upper bound on waiting for the network before switching anyway. */
  timeoutMs?: number;
}

/**
 * §15.3: 「登出、換帳號或刪 account 時，先 unregister／停用舊 profile 的 push
 * token，再切換本地 namespace」.
 *
 * The order matters twice over. The unregister call needs the outgoing
 * session's token, which the switch destroys. And until the switch, every wake
 * still validates against the outgoing profile — so it must stop arriving
 * before the namespace changes, not after.
 *
 * The wait is bounded: an unreachable server must not keep someone signed in to
 * an account they asked to leave. If the call does not finish in time the
 * switch happens anyway, and the dropped local generation makes any wake that
 * still arrives a no-op.
 */
export async function switchNamespaceAfterUnregister(
  steps: NamespaceSwitchSteps,
): Promise<void> {
  const timeoutMs = steps.timeoutMs ?? 4000;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      steps.unregister().catch(() => undefined),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
  await steps.dismissAlerts().catch(() => undefined);
  steps.switchNamespace();
}

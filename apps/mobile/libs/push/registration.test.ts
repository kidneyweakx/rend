// §15.3 token lifecycle: signed-in only, a 404 means the feature is absent,
// denied permission never registers (and never touches the inbox), the
// generation is kept per profile, and the old token is unregistered *before*
// the local namespace switches.

import { describe, expect, test } from "bun:test";
import type { PushDeviceResponse } from "@repo/core";
import {
  createPushRegistrar,
  switchNamespaceAfterUnregister,
  type PushApi,
} from "./registration";
import {
  isPushServerAbsentSync,
  readPushRegistrationSync,
  writePushRegistrationSync,
  type PushPermission,
} from "./store";
import { memoryStore } from "./test-helpers";
import { handleWake, type WakeDependencies } from "./wake";

const A = "account:u_a";
const B = "account:u_b";
const GUEST = "guest:abc";
const TOKEN = "ExponentPushToken[device]";
const NOW = 1_800_000_000_000;

interface FakeServer {
  enabled: boolean;
  /** token → { owner, generation, wakeEnabled } */
  rows: Map<string, { owner: string; generation: string; wakeEnabled: boolean }>;
  calls: string[];
  failUnregister?: boolean;
}

/** The server's contract from `routes/push.ts`, per session owner. */
function fakeApi(server: FakeServer, owner: () => string): PushApi {
  let generations = 0;
  return {
    async register(token, wakeEnabled) {
      server.calls.push(`register:${owner()}:${wakeEnabled}`);
      if (!server.enabled) return null;
      const row = server.rows.get(token);
      const generation =
        row && row.owner === owner() ? row.generation : `gen-${++generations}`;
      server.rows.set(token, { owner: owner(), generation, wakeEnabled });
      return { generation, wakeEnabled } satisfies PushDeviceResponse;
    },
    async setWake(token, enabled) {
      server.calls.push(`wake:${owner()}:${enabled}`);
      if (!server.enabled) return null;
      const row = server.rows.get(token);
      if (!row || row.owner !== owner()) return null;
      row.wakeEnabled = enabled;
      return { generation: row.generation, wakeEnabled: enabled };
    },
    async unregister(token) {
      server.calls.push(`unregister:${owner()}`);
      if (server.failUnregister) throw new Error("offline");
      if (!server.enabled) return;
      const row = server.rows.get(token);
      if (row?.owner === owner()) server.rows.delete(token);
    },
  };
}

function setup(
  options: {
    enabled?: boolean;
    permission?: PushPermission;
    wants?: boolean;
    token?: string | null;
  } = {},
) {
  const store = memoryStore();
  const server: FakeServer = { enabled: options.enabled ?? true, rows: new Map(), calls: [] };
  const session = { owner: "u_a" };
  const state = {
    permission: options.permission ?? ("granted" as PushPermission),
    wants: options.wants ?? true,
    token: options.token === undefined ? TOKEN : options.token,
    tokenRequests: 0,
  };
  const registrar = createPushRegistrar({
    api: fakeApi(server, () => session.owner),
    store,
    isAccountProfile: (profileKey) => profileKey.startsWith("account:"),
    getToken: async () => {
      state.tokenRequests += 1;
      return state.token;
    },
    permission: async () => state.permission,
    wantsAlerts: async () => state.wants,
    now: () => NOW,
  });
  return { store, server, session, state, registrar };
}

describe("reconcile", () => {
  test("registers once an OS alert is wanted, and keeps the generation per profile", async () => {
    const { store, server, registrar } = setup();
    expect(await registrar.reconcile(A)).toBe("registered");
    const saved = readPushRegistrationSync(store, A);
    expect(saved).toMatchObject({ token: TOKEN, wakeEnabled: true });
    expect(saved?.generation).toBe(server.rows.get(TOKEN)?.generation);
    expect(readPushRegistrationSync(store, B)).toBeNull();

    // Nothing changed: no second request.
    expect(await registrar.reconcile(A)).toBe("unchanged");
    expect(server.calls).toEqual(["register:u_a:true"]);
  });

  test("a guest never registers", async () => {
    const { server, state, registrar } = setup();
    expect(await registrar.reconcile(GUEST)).toBe("guest");
    expect(server.calls).toEqual([]);
    expect(state.tokenRequests).toBe(0);
  });

  test("permission denied: no token asked for, nothing registered", async () => {
    const { store, server, state, registrar } = setup({ permission: "denied" });
    expect(await registrar.reconcile(A)).toBe("idle");
    expect(state.tokenRequests).toBe(0);
    expect(server.calls).toEqual([]);
    expect(readPushRegistrationSync(store, A)).toBeNull();
  });

  test("no OS-alert topping: nothing registered", async () => {
    const { server, registrar } = setup({ wants: false });
    expect(await registrar.reconcile(A)).toBe("idle");
    expect(server.calls).toEqual([]);
  });

  test("a 404 on register means the feature is absent — and stays quiet for a while", async () => {
    const { store, server, registrar } = setup({ enabled: false });
    expect(await registrar.reconcile(A)).toBe("absent");
    expect(isPushServerAbsentSync(store, NOW)).toBe(true);
    expect(readPushRegistrationSync(store, A)).toBeNull();

    // Neither a later reconcile nor the once-per-launch refresh asks again
    // while the marker is fresh.
    expect(await registrar.reconcile(A)).toBe("absent");
    expect(await registrar.reconcile(A, { refresh: true })).toBe("absent");
    expect(server.calls).toEqual(["register:u_a:true"]);
  });

  test("turning the last OS alert off flips the wake switch, keeping the generation", async () => {
    const { store, server, state, registrar } = setup();
    await registrar.reconcile(A);
    const generation = readPushRegistrationSync(store, A)?.generation;

    state.wants = false;
    expect(await registrar.reconcile(A)).toBe("wake_updated");
    expect(readPushRegistrationSync(store, A)).toMatchObject({ generation, wakeEnabled: false });
    expect(server.rows.get(TOKEN)?.wakeEnabled).toBe(false);

    state.wants = true;
    expect(await registrar.reconcile(A)).toBe("wake_updated");
    expect(server.rows.get(TOKEN)?.wakeEnabled).toBe(true);
    expect(server.calls).toEqual(["register:u_a:true", "wake:u_a:false", "wake:u_a:true"]);
  });

  test("permission revoked in iOS Settings turns the wake switch off", async () => {
    const { server, state, registrar } = setup();
    await registrar.reconcile(A);
    state.permission = "denied";
    expect(await registrar.reconcile(A)).toBe("wake_updated");
    expect(server.rows.get(TOKEN)?.wakeEnabled).toBe(false);
  });

  test("a 404 from the wake switch is answered by registering again", async () => {
    const { store, server, registrar } = setup();
    writePushRegistrationSync(store, A, {
      token: TOKEN,
      generation: "gen-stale",
      wakeEnabled: false,
      registeredAt: NOW - 1,
    });
    expect(await registrar.reconcile(A)).toBe("registered");
    expect(server.calls).toEqual(["wake:u_a:true", "register:u_a:true"]);
    expect(readPushRegistrationSync(store, A)?.generation).not.toBe("gen-stale");
  });

  test("a rotated token re-registers; refresh re-registers idempotently", async () => {
    const { store, server, state, registrar } = setup();
    await registrar.reconcile(A);
    const generation = readPushRegistrationSync(store, A)?.generation;

    expect(await registrar.reconcile(A, { refresh: true })).toBe("registered");
    // Same account, same token: the server keeps the generation.
    expect(readPushRegistrationSync(store, A)?.generation).toBe(generation);

    state.token = "ExponentPushToken[rotated]";
    expect(await registrar.reconcile(A)).toBe("registered");
    expect(readPushRegistrationSync(store, A)?.token).toBe("ExponentPushToken[rotated]");
    expect(server.calls).toHaveLength(3);
  });

  test("no token (simulator, no APNs) is an honest no", async () => {
    const { server, registrar } = setup({ token: null });
    expect(await registrar.reconcile(A)).toBe("no_token");
    expect(server.calls).toEqual([]);
  });
});

describe("unregister before the namespace switch", () => {
  test("unregisters with the outgoing session, then switches", async () => {
    const { store, server, session, registrar } = setup();
    await registrar.reconcile(A);
    const order: string[] = [];

    await switchNamespaceAfterUnregister({
      unregister: async () => {
        order.push(`unregister-as:${session.owner}`);
        await registrar.unregister(A);
      },
      dismissAlerts: async () => {
        order.push("dismiss");
      },
      switchNamespace: () => {
        order.push("switch");
        session.owner = "nobody";
      },
    });

    expect(order).toEqual(["unregister-as:u_a", "dismiss", "switch"]);
    expect(server.calls.at(-1)).toBe("unregister:u_a");
    expect(server.rows.has(TOKEN)).toBe(false);
    expect(readPushRegistrationSync(store, A)).toBeNull();
  });

  test("offline: the local generation is forgotten anyway, and the switch still happens", async () => {
    const { store, server, registrar } = setup();
    await registrar.reconcile(A);
    server.failUnregister = true;
    let switched = false;

    await switchNamespaceAfterUnregister({
      unregister: () => registrar.unregister(A),
      dismissAlerts: async () => undefined,
      switchNamespace: () => {
        switched = true;
      },
    });

    expect(switched).toBe(true);
    expect(readPushRegistrationSync(store, A)).toBeNull();
  });

  test("a hanging server does not keep anyone signed in", async () => {
    let switched = false;
    await switchNamespaceAfterUnregister({
      unregister: () => new Promise<void>(() => undefined),
      dismissAlerts: async () => undefined,
      switchNamespace: () => {
        switched = true;
      },
      timeoutMs: 5,
    });
    expect(switched).toBe(true);
  });

  test("a wake that arrives after the switch finds no generation and is dropped", async () => {
    const { store, server, session, registrar } = setup();
    await registrar.reconcile(A);
    const generation = server.rows.get(TOKEN)?.generation ?? "";
    let profileKey = A;
    await switchNamespaceAfterUnregister({
      unregister: () => registrar.unregister(A),
      dismissAlerts: async () => undefined,
      switchNamespace: () => {
        session.owner = "u_b";
        profileKey = B;
      },
    });

    let synced = false;
    const deps: WakeDependencies = {
      currentProfileKey: () => profileKey,
      isAccountProfile: (key) => key.startsWith("account:"),
      readRegistration: (key) => readPushRegistrationSync(store, key),
      sync: async () => {
        synced = true;
        return "ok";
      },
      backfillInbox: async () => [],
      readInfoSubscriptions: async () => [],
      isForeground: () => false,
      permissionGranted: async () => true,
      readQuietHours: () => ({ enabled: false, startHour: 0, endHour: 0 }),
      now: () => new Date(),
      notify: async () => undefined,
    };
    const late = await handleWake({ data: { body: { kind: "wake", generation } } }, deps);
    expect(late).toEqual({ kind: "dropped", reason: "unregistered" });
    expect(synced).toBe(false);

    // B registers the same physical token: the server moves it with a fresh
    // generation, and A's old one still does not validate.
    await registrar.reconcile(B);
    const moved = await handleWake({ data: { body: { kind: "wake", generation } } }, deps);
    expect(moved).toEqual({ kind: "dropped", reason: "generation" });
    expect(synced).toBe(false);
  });

  test("account deletion forgets without calling the server", async () => {
    const { store, server, registrar } = setup();
    await registrar.reconcile(A);
    const before = server.calls.length;
    registrar.forget(A);
    expect(readPushRegistrationSync(store, A)).toBeNull();
    expect(server.calls).toHaveLength(before);
  });
});

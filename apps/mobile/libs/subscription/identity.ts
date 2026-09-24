// Keeping RevenueCat's idea of "who is this" equal to the xrend session.
//
// spec §3.5: `app_user_id` *is* the xrend userId. A RevenueCat anonymous id maps
// back to no account, so a purchase made under one arrives as a webhook with
// nowhere to go. Three rules follow, and this module is where they live:
//
// 1. The SDK is configured only once there is a userId, and configured *with*
//    it — `configure({ appUserID })` is RevenueCat's way of starting identified,
//    so no anonymous id is ever created first. A guest never configures it.
// 2. A different account signing in is a `logIn(userId)`.
// 3. Before any purchase, the SDK's current id is checked against the session.
//    If they cannot be made equal, there is no purchase.
//
// Signing out calls `logOut()` so the next account on this phone does not
// inherit the last one's store identity. RevenueCat puts a fresh anonymous id
// in its place — unavoidable with its API — but nothing can buy under it:
// purchasing requires rule 3, and rule 3 requires a session.
//
// The SDK is injected so this is testable under bun without a native module.

export interface PurchasesIdentityClient {
  configure(options: { apiKey: string; appUserID: string }): void;
  getAppUserID(): Promise<string>;
  isAnonymous(): Promise<boolean>;
  logIn(appUserID: string): Promise<unknown>;
  logOut(): Promise<unknown>;
}

export interface IdentitySync {
  /** Follow the session: its userId, or null once signed out. Serialised; never throws. */
  sync(userId: string | null): Promise<void>;
  /** Before a purchase: is the store's current id exactly `userId`? Tries once to make it so. */
  ensure(userId: string): Promise<boolean>;
}

export function createIdentitySync(client: PurchasesIdentityClient, apiKey: string): IdentitySync {
  let configured = false;
  // Every step waits for the previous one. A sign-out racing a sign-in must not
  // interleave into "logged in, then logged out".
  let queue: Promise<void> = Promise.resolve();

  const enqueue = <T>(step: () => Promise<T>): Promise<T> => {
    const run = queue.then(step);
    queue = run.then(
      () => undefined,
      () => undefined
    );
    return run;
  };

  async function follow(userId: string | null): Promise<void> {
    if (userId === null) {
      // Never configured ⇒ nothing is identified, and configuring now would
      // mint exactly the anonymous id rule 1 exists to prevent.
      if (!configured) return;
      if (await client.isAnonymous()) return;
      await client.logOut();
      return;
    }

    if (!configured) {
      client.configure({ apiKey, appUserID: userId });
      configured = true;
      return;
    }
    if ((await client.getAppUserID()) !== userId) await client.logIn(userId);
  }

  return {
    sync(userId) {
      // Best effort: a failed identity step must never break the screen that
      // triggered it. `ensure` re-checks before anything is bought.
      return enqueue(() => follow(userId)).catch(() => undefined);
    },

    ensure(userId) {
      return enqueue(async () => {
        await follow(userId);
        return (await client.getAppUserID()) === userId;
      }).catch(() => false);
    },
  };
}

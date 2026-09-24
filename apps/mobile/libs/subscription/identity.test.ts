// spec §3.5: RevenueCat's app_user_id is the xrend userId. It is configured only
// with one, never anonymously; a guest never touches it; sign-out logs it out;
// and nothing is bought unless the store's id equals the session's.

import { describe, expect, test } from 'bun:test';
import { createIdentitySync, type PurchasesIdentityClient } from './identity';

class FakePurchases implements PurchasesIdentityClient {
  calls: string[] = [];
  appUserId: string | null = null;
  anonymous = false;
  failLogIn = false;

  configure(options: { apiKey: string; appUserID: string }): void {
    this.calls.push(`configure:${options.apiKey}:${options.appUserID}`);
    this.appUserId = options.appUserID;
  }

  async getAppUserID(): Promise<string> {
    if (this.appUserId === null) throw new Error('not configured');
    return this.appUserId;
  }

  async isAnonymous(): Promise<boolean> {
    return this.anonymous;
  }

  async logIn(id: string): Promise<unknown> {
    this.calls.push(`logIn:${id}`);
    if (this.failLogIn) throw new Error('network');
    this.appUserId = id;
    this.anonymous = false;
    return {};
  }

  async logOut(): Promise<unknown> {
    this.calls.push('logOut');
    // What RevenueCat does: a fresh anonymous id takes the old one's place.
    this.appUserId = '$RCAnonymousID:fresh';
    this.anonymous = true;
    return {};
  }
}

describe('createIdentitySync', () => {
  test('a guest never configures the SDK, so no anonymous id is ever minted', async () => {
    const client = new FakePurchases();
    const sync = createIdentitySync(client, 'appl_key');
    await sync.sync(null);
    expect(client.calls).toEqual([]);
  });

  test('the first session configures the SDK already identified as that user', async () => {
    const client = new FakePurchases();
    const sync = createIdentitySync(client, 'appl_key');
    await sync.sync('u_1');
    expect(client.calls).toEqual(['configure:appl_key:u_1']);
  });

  test('the same session again changes nothing', async () => {
    const client = new FakePurchases();
    const sync = createIdentitySync(client, 'appl_key');
    await sync.sync('u_1');
    await sync.sync('u_1');
    expect(client.calls).toEqual(['configure:appl_key:u_1']);
  });

  test('sign-out logs RevenueCat out; the next account logs in', async () => {
    const client = new FakePurchases();
    const sync = createIdentitySync(client, 'appl_key');
    await sync.sync('u_1');
    await sync.sync(null);
    await sync.sync('u_2');
    expect(client.calls).toEqual(['configure:appl_key:u_1', 'logOut', 'logIn:u_2']);
  });

  test('an account switch without a sign-out in between is a logIn', async () => {
    const client = new FakePurchases();
    const sync = createIdentitySync(client, 'appl_key');
    await sync.sync('u_1');
    await sync.sync('u_2');
    expect(client.calls).toEqual(['configure:appl_key:u_1', 'logIn:u_2']);
  });

  test('signing out twice does not log out an already anonymous store', async () => {
    const client = new FakePurchases();
    const sync = createIdentitySync(client, 'appl_key');
    await sync.sync('u_1');
    await sync.sync(null);
    await sync.sync(null);
    expect(client.calls.filter((call) => call === 'logOut')).toHaveLength(1);
  });

  test('racing steps run in order — a sign-in queued after a sign-out ends signed in', async () => {
    const client = new FakePurchases();
    const sync = createIdentitySync(client, 'appl_key');
    await sync.sync('u_1');
    void sync.sync(null);
    await sync.sync('u_2');
    expect(await client.getAppUserID()).toBe('u_2');
  });

  test('ensure: a purchase may go ahead only when the store id is the session’s', async () => {
    const client = new FakePurchases();
    const sync = createIdentitySync(client, 'appl_key');
    await sync.sync('u_1');
    expect(await sync.ensure('u_1')).toBe(true);
  });

  test('ensure pins a drifted store id back before buying', async () => {
    const client = new FakePurchases();
    const sync = createIdentitySync(client, 'appl_key');
    await sync.sync('u_1');
    client.appUserId = '$RCAnonymousID:drift';
    expect(await sync.ensure('u_1')).toBe(true);
    expect(client.calls).toContain('logIn:u_1');
  });

  test('ensure refuses when the store cannot be made to agree', async () => {
    const client = new FakePurchases();
    const sync = createIdentitySync(client, 'appl_key');
    await sync.sync('u_1');
    client.appUserId = '$RCAnonymousID:drift';
    client.failLogIn = true;
    expect(await sync.ensure('u_1')).toBe(false);
  });

  test('a failed step never throws into the screen that triggered it', async () => {
    const client = new FakePurchases();
    client.failLogIn = true;
    const sync = createIdentitySync(client, 'appl_key');
    await sync.sync('u_1');
    await expect(sync.sync('u_2')).resolves.toBeUndefined();
  });
});

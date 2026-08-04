// Accounts on other servers that a xrend account can publish as.
//
// These rows contain the only third-party credentials xrend holds. They are
// server-only: no wire type has a token or client-secret field. D1 is the right
// boundary because links are listed/deleted by account and OAuth state must be
// consumed atomically; none of these values is ever exposed as public content.

import type { LinkedAccount } from '@repo/core';
import type { RegisteredApp } from '../links/mastodon';
import type { Store } from './store';

const STATE_TTL_MS = 10 * 60 * 1000;

export interface StoredLink {
  host: string;
  handle: string;
  name: string | null;
  accessToken: string;
  linkedAt: number;
}

/** Never leaves the Worker with the token attached. */
export function toWireLink(link: StoredLink): LinkedAccount {
  return { host: link.host, handle: link.handle, name: link.name, linkedAt: link.linkedAt };
}

interface LinkRow {
  host: string;
  handle: string;
  name: string | null;
  access_token: string;
  linked_at: number;
}

function linkFrom(row: LinkRow): StoredLink {
  return {
    host: row.host,
    handle: row.handle,
    name: row.name,
    accessToken: row.access_token,
    linkedAt: row.linked_at,
  };
}

export async function getLink(
  store: Store,
  userId: string,
  host: string
): Promise<StoredLink | null> {
  const row = await store.db
    .prepare(
      `SELECT host, handle, name, access_token, linked_at
       FROM linked_accounts WHERE user_id = ? AND host = ?`
    )
    .bind(userId, host)
    .first<LinkRow>();
  return row ? linkFrom(row) : null;
}

export async function putLink(store: Store, userId: string, link: StoredLink): Promise<void> {
  await store.db
    .prepare(
      `INSERT INTO linked_accounts
         (user_id, host, handle, name, access_token, linked_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (user_id, host) DO UPDATE SET
         handle = excluded.handle,
         name = excluded.name,
         access_token = excluded.access_token,
         linked_at = excluded.linked_at`
    )
    .bind(userId, link.host, link.handle, link.name, link.accessToken, link.linkedAt)
    .run();
}

export async function deleteLink(store: Store, userId: string, host: string): Promise<void> {
  await store.db
    .prepare('DELETE FROM linked_accounts WHERE user_id = ? AND host = ?')
    .bind(userId, host)
    .run();
}

export async function listLinks(store: Store, userId: string): Promise<StoredLink[]> {
  const { results } = await store.db
    .prepare(
      `SELECT host, handle, name, access_token, linked_at
       FROM linked_accounts
       WHERE user_id = ?
       ORDER BY linked_at DESC, host`
    )
    .bind(userId)
    .all<LinkRow>();
  return results.map(linkFrom);
}

/** Account deletion. D1 has no scan page to truncate. */
export async function forgetLinks(store: Store, userId: string): Promise<number> {
  const result = await store.db
    .prepare('DELETE FROM linked_accounts WHERE user_id = ?')
    .bind(userId)
    .run();
  return result.meta.changes ?? 0;
}

interface AppRow {
  client_id: string;
  client_secret: string;
  redirect_uri: string;
}

export async function getApp(store: Store, host: string): Promise<RegisteredApp | null> {
  const row = await store.db
    .prepare(
      `SELECT client_id, client_secret, redirect_uri
       FROM oauth_apps WHERE host = ?`
    )
    .bind(host)
    .first<AppRow>();
  return row
    ? { clientId: row.client_id, clientSecret: row.client_secret, redirectUri: row.redirect_uri }
    : null;
}

export async function putApp(
  store: Store,
  host: string,
  app: RegisteredApp
): Promise<void> {
  await store.db
    .prepare(
      `INSERT INTO oauth_apps (host, client_id, client_secret, redirect_uri)
       VALUES (?, ?, ?, ?)
       ON CONFLICT (host) DO UPDATE SET
         client_id = excluded.client_id,
         client_secret = excluded.client_secret,
         redirect_uri = excluded.redirect_uri`
    )
    .bind(host, app.clientId, app.clientSecret, app.redirectUri)
    .run();
}

export async function createState(
  store: Store,
  userId: string,
  host: string,
  now: number
): Promise<string> {
  const state = crypto.randomUUID().replace(/-/g, '');
  await store.db
    .prepare('INSERT INTO oauth_states (state, user_id, host, expires_at) VALUES (?, ?, ?, ?)')
    .bind(state, userId, host, now + STATE_TTL_MS)
    .run();
  return state;
}

/**
 * Burn state and return it in one statement.
 *
 * `get` followed by `delete` lets two simultaneous callbacks both observe the
 * row before either deletion lands. `DELETE … RETURNING` gives exactly one of
 * them ownership; expiry is checked only after the row is irreversibly gone.
 */
export async function consumeState(
  store: Store,
  state: string,
  now: number
): Promise<{ userId: string; host: string } | null> {
  const consumed = await store.db
    .prepare(
      `DELETE FROM oauth_states WHERE state = ?
       RETURNING user_id, host, expires_at`
    )
    .bind(state)
    .first<{ user_id: string; host: string; expires_at: number }>();

  if (!consumed || consumed.expires_at < now) return null;
  return { userId: consumed.user_id, host: consumed.host };
}

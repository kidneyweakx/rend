// Talking to another Mastodon server as one of its users.
//
// This is the only outbound path in xrend that carries somebody's credential,
// so it is deliberately small: register an app, trade a code for a token, ask
// who the token belongs to, post a status. Nothing else. There is no read side
// here — subscriptions read public timelines anonymously, and a token that can
// only write is a token that cannot quietly become a scraper.
//
// Mastodon only. Misskey's API is different and matters.town has no write API
// at all — it is a publishing gateway, so a Matters article can be read out of
// it and nothing can be pushed in. Saying so plainly is better than a "link"
// button that fails at the last step.

const USER_AGENT = 'xrend/0.1 (+account link)';
const TIMEOUT_MS = 10_000;

/**
 * `write:statuses` and nothing else.
 *
 * Not `write`, which would include follows, blocks, and media; not `read`,
 * which would hand xrend somebody's whole home timeline for a feature that
 * publishes one post. If this list ever needs to grow, the reason belongs in
 * the commit that grows it.
 */
export const LINK_SCOPES = 'write:statuses';

export interface RegisteredApp {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
}

export interface LinkedIdentity {
  handle: string;
  name: string | null;
}

export type LinkFailure = 'unreachable' | 'not_mastodon' | 'rejected' | 'expired';

export type LinkResult<T> = { ok: true; value: T } | { ok: false; reason: LinkFailure };

async function call(
  url: string,
  init: RequestInit & { form?: Record<string, string> }
): Promise<Response | LinkFailure> {
  const { form, ...rest } = init;
  try {
    const response = await fetch(url, {
      ...rest,
      headers: {
        accept: 'application/json',
        'user-agent': USER_AGENT,
        ...(form ? { 'content-type': 'application/x-www-form-urlencoded' } : {}),
        ...rest.headers,
      },
      body: form ? new URLSearchParams(form).toString() : rest.body,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    return response;
  } catch {
    return 'unreachable';
  }
}

async function json(response: Response): Promise<Record<string, unknown> | null> {
  try {
    const parsed: unknown = await response.json();
    return typeof parsed === 'object' && parsed !== null
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

/**
 * Register xrend as an OAuth client on a server we have not met before.
 *
 * One registration per host, reused for everyone who links an account there —
 * a client id identifies the *application*, not the person, so minting a fresh
 * one per user would litter every instance's admin panel with duplicates of us.
 */
export async function registerApp(
  host: string,
  redirectUri: string
): Promise<LinkResult<RegisteredApp>> {
  const response = await call(`https://${host}/api/v1/apps`, {
    method: 'POST',
    form: {
      client_name: 'xrend',
      redirect_uris: redirectUri,
      scopes: LINK_SCOPES,
      website: 'https://xrend.app',
    },
  });
  if (typeof response === 'string') return { ok: false, reason: response };
  if (!response.ok) return { ok: false, reason: 'not_mastodon' };

  const body = await json(response);
  const clientId = text(body?.client_id);
  const clientSecret = text(body?.client_secret);
  if (!clientId || !clientSecret) return { ok: false, reason: 'not_mastodon' };

  return { ok: true, value: { clientId, clientSecret, redirectUri } };
}

export function authorizeUrl(host: string, app: RegisteredApp, state: string): string {
  const url = new URL(`https://${host}/oauth/authorize`);
  url.searchParams.set('client_id', app.clientId);
  url.searchParams.set('redirect_uri', app.redirectUri);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('scope', LINK_SCOPES);
  url.searchParams.set('state', state);
  return url.toString();
}

export async function exchangeCode(
  host: string,
  app: RegisteredApp,
  code: string
): Promise<LinkResult<string>> {
  const response = await call(`https://${host}/oauth/token`, {
    method: 'POST',
    form: {
      grant_type: 'authorization_code',
      client_id: app.clientId,
      client_secret: app.clientSecret,
      redirect_uri: app.redirectUri,
      scope: LINK_SCOPES,
      code,
    },
  });
  if (typeof response === 'string') return { ok: false, reason: response };
  // A used or expired code comes back 400 — worth its own reason, because the
  // fix is "try again", not "check the hostname".
  if (response.status === 400 || response.status === 401) {
    return { ok: false, reason: 'expired' };
  }
  if (!response.ok) return { ok: false, reason: 'rejected' };

  const token = text((await json(response))?.access_token);
  return token ? { ok: true, value: token } : { ok: false, reason: 'rejected' };
}

/**
 * Who does this token belong to?
 *
 * Always called before a link is stored. The handle has to come from the server
 * that issued the token rather than from whatever the client claimed, or the
 * settings screen would be showing a name nobody verified.
 */
export async function verifyCredentials(
  host: string,
  accessToken: string
): Promise<LinkResult<LinkedIdentity>> {
  const response = await call(`https://${host}/api/v1/accounts/verify_credentials`, {
    headers: { authorization: `Bearer ${accessToken}` },
  });
  if (typeof response === 'string') return { ok: false, reason: response };
  if (response.status === 401 || response.status === 403) {
    return { ok: false, reason: 'rejected' };
  }
  if (!response.ok) return { ok: false, reason: 'not_mastodon' };

  const body = await json(response);
  const username = text(body?.username);
  if (!username) return { ok: false, reason: 'not_mastodon' };

  return {
    ok: true,
    value: { handle: `@${username}@${host}`, name: text(body?.display_name) },
  };
}

/**
 * Publish a status as the linked account.
 *
 * `unlisted` on purpose. A cross-post is a copy of something whose home is
 * here; putting it on that instance's public timeline would push xrend into a
 * room it is only visiting. Followers still see it, and the author can boost it
 * themselves if they want it louder.
 */
export async function postStatus(
  host: string,
  accessToken: string,
  status: string,
  idempotencyKey: string
): Promise<LinkResult<string | null>> {
  const response = await call(`https://${host}/api/v1/statuses`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${accessToken}`,
      // Same xrend post retried is the same status over there, not a second one.
      'idempotency-key': idempotencyKey,
    },
    form: { status, visibility: 'unlisted' },
  });
  if (typeof response === 'string') return { ok: false, reason: response };
  if (response.status === 401 || response.status === 403) {
    return { ok: false, reason: 'rejected' };
  }
  if (!response.ok) return { ok: false, reason: 'rejected' };

  return { ok: true, value: text((await json(response))?.url) };
}

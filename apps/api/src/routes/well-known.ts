// The two files the platforms fetch to decide whether this domain is allowed to
// own passkeys for the app.
//
// They have to come from the Worker because the Worker *is* the domain: the
// passkey rpID, the ActivityPub host and this API are all the same hostname, so
// there is no separate web server to drop a static file on.
//
// Both are unauthenticated, cached, and 404 when unconfigured — an
// apple-app-site-association naming the wrong team id is worse than none,
// because iOS caches what it fetches and will not offer the passkey again for a
// long time afterwards.

import { Hono } from 'hono';
import type { AppBindings, Env } from '../env';
import { notFound } from '../http';

export const wellKnownRoutes = new Hono<AppBindings>();

/**
 * Apple fetches this through its CDN and caches it hard, so a short max-age on
 * our side is about redeploys during setup, not about request volume.
 */
const CACHE_CONTROL = 'public, max-age=300';

function appIds(env: Env): string[] {
  return (env.APPLE_APP_IDS ?? '')
    .split(',')
    .map((id) => id.trim())
    .filter(Boolean);
}

function certFingerprints(env: Env): string[] {
  return (env.ANDROID_CERT_FINGERPRINTS ?? '')
    .split(',')
    .map((fingerprint) => fingerprint.trim().toUpperCase())
    .filter(Boolean);
}

/**
 * `GET /.well-known/apple-app-site-association`
 *
 * Must be served as JSON, over HTTPS, with no redirect and no authentication.
 * Only the `webcredentials` section is present — xrend has no universal links, so
 * claiming `applinks` would be asserting something untrue about which URLs the
 * app handles.
 */
wellKnownRoutes.get('/.well-known/apple-app-site-association', (c) => {
  const apps = appIds(c.env);
  if (apps.length === 0) throw notFound('No Apple app is associated with this host.');

  return new Response(JSON.stringify({ webcredentials: { apps } }), {
    headers: {
      // Apple requires `application/json`, and specifically not
      // `application/pkcs7-mime` — unsigned is correct for modern iOS.
      'content-type': 'application/json',
      'cache-control': CACHE_CONTROL,
    },
  });
});

/**
 * `GET /.well-known/api-catalog` — RFC 9727, for agents looking for the API.
 *
 * Always on: unlike the two files above it asserts nothing about another
 * party, only where this host's own documentation lives. Built from the request
 * origin rather than a configured domain so workers.dev and xrend.app each
 * describe themselves, the same way the rest of the Worker answers on both.
 *
 * There is no `service-desc`. xrend has no OpenAPI document, and linking a
 * machine-readable description that does not exist — or one generated to look
 * complete — is the rule-8 kind of answer. `service-doc` points at the page the
 * website builds from the same list of routes a person reads.
 */
wellKnownRoutes.get('/.well-known/api-catalog', (c) => {
  const origin = new URL(c.req.url).origin;
  const linkset = {
    linkset: [
      {
        anchor: `${origin}/v1/`,
        'service-doc': [
          { href: `${origin}/developers`, type: 'text/html' },
          { href: `${origin}/developers.md`, type: 'text/markdown' },
        ],
        status: [{ href: `${origin}/health`, type: 'application/json' }],
      },
    ],
  };

  return new Response(JSON.stringify(linkset), {
    headers: {
      'content-type': 'application/linkset+json; profile="https://www.rfc-editor.org/info/rfc9727"',
      'cache-control': 'public, max-age=3600',
      link: `<${origin}/.well-known/api-catalog>; rel="api-catalog"`,
    },
  });
});

/**
 * `GET /.well-known/assetlinks.json` — the Android half.
 *
 * `delegate_permission/common.get_login_creds` is the one that authorises
 * passkeys; `handle_all_urls` is for app links and is deliberately absent for
 * the same reason `applinks` is above.
 */
wellKnownRoutes.get('/.well-known/assetlinks.json', (c) => {
  const packageName = c.env.ANDROID_PACKAGE_NAME?.trim();
  const fingerprints = certFingerprints(c.env);
  if (!packageName || fingerprints.length === 0) {
    throw notFound('No Android app is associated with this host.');
  }

  return new Response(
    JSON.stringify([
      {
        relation: ['delegate_permission/common.get_login_creds'],
        target: {
          namespace: 'android_app',
          package_name: packageName,
          sha256_cert_fingerprints: fingerprints,
        },
      },
    ]),
    { headers: { 'content-type': 'application/json', 'cache-control': CACHE_CONTROL } }
  );
});

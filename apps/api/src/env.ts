import type { SubscriptionRecord } from '@repo/core';

export interface Env {
  /**
   * Post bodies and everything else that is only ever read back whole. Key
   * layout is documented in `storage/keys.ts`.
   */
  XREND_BUCKET: R2Bucket;

  /**
   * The index: everything a request filters, sorts, counts or joins on.
   *
   * Split this way because D1 has a hard 10 GB ceiling while the federated
   * ingest's volume is decided by other people's servers — see
   * `migrations/0001_posts_and_users.sql` and spec.md §2.1.
   */
  XREND_DB: D1Database;

  /**
   * Native burst guards. Optional in the runtime type because unit tests and
   * direct local Hono calls intentionally omit Cloudflare platform bindings.
   */
  POSTS_RATE_LIMITER?: RateLimit;
  REACTIONS_RATE_LIMITER?: RateLimit;
  REPORTS_RATE_LIMITER?: RateLimit;
  SEARCH_RATE_LIMITER?: RateLimit;
  AUTH_RATE_LIMITER?: RateLimit;
  /** Guest-readable routes. See `withViewerLimit` for why this one exists. */
  FEED_RATE_LIMITER?: RateLimit;
  /** Probing and subscribing to a 聯邦來源 — outbound requests to a host the caller picks. */
  SOURCES_RATE_LIMITER?: RateLimit;
  /** 「用 AI 再軟一次」. A subscriber has no monthly count, so this is their only ceiling. */
  AI_SOFTEN_RATE_LIMITER?: RateLimit;
  /** 還原購買 — each call is a request to RevenueCat's REST API on our key. */
  SUBSCRIPTION_RATE_LIMITER?: RateLimit;
  /** 資訊提醒 device registration — register, wake switch, unregister. */
  PUSH_RATE_LIMITER?: RateLimit;

  /** HMAC key for anonymous session tokens. `wrangler secret put SESSION_SECRET`. */
  SESSION_SECRET: string;
  /** Gemini Flash model id, e.g. `gemini-flash-latest`. */
  GEMINI_MODEL?: string;
  /** Cloudflare AI Gateway `google-ai-studio` base URL. Absent ⇒ rules softener. */
  AI_GATEWAY_BASE_URL?: string;
  /** Absent ⇒ rules softener. */
  GEMINI_API_KEY?: string;

  /**
   * The public hostname this instance federates *out* as, e.g. `xrend.example`.
   *
   * Absent ⇒ every ActivityPub route returns 404. Federation is off rather than
   * half-on: an actor served under the wrong host is worse than no actor.
   *
   * Does not affect ingest — pulling public posts in needs no identity of our
   * own, so the feed can fill up before this is set.
   */
  FEDIVERSE_DOMAIN?: string;

  /**
   * JSON array of sources to pull public posts from. Two entry shapes:
   *
   *   {"host":"klog.tw","tag":"貓","category":"cat_calories"}
   *   {"actor":"@hi176@matters.town","category":"soft_daily"}
   *
   * A `tag` entry reads a Mastodon hashtag timeline — cheap, many authors, and
   * unavailable on instances that turned public timelines off. An `actor` entry
   * reads one account's ActivityPub outbox, which works on every fediverse
   * server and is the only way into matters.town and g0v.social.
   *
   * The operator declares which xrend category a source maps to. Nothing here
   * guesses a category from the content — see rule 8.
   */
  FEDIVERSE_SOURCES?: string;

  /**
   * The former name of `FEDIVERSE_SOURCES`, still read so a rename does not
   * silently switch ingest off on an instance that already had it configured.
   * Ignored when `FEDIVERSE_SOURCES` is set.
   */
  FEDIVERSE_TAG_SOURCES?: string;

  /**
   * OAuth redirect URI for 連結帳號 — linking a Mastodon account so posts can
   * also be published there. The app's scheme plus a path, e.g.
   * `xrend://oauth/mastodon`.
   *
   * Absent ⇒ every `/v1/links` route 404s, same as federation and passkeys. A
   * client registered against a redirect URI that cannot reach this app is not
   * a degraded feature: the ceremony always dies at the callback, and it leaves
   * a registration for a broken app on somebody else's server every time.
   */
  MASTODON_LINK_REDIRECT_URI?: string;

  /**
   * The domain passkeys are scoped to. Defaults to `FEDIVERSE_DOMAIN`.
   *
   * Must match the `webcredentials:` entry in the app's Associated Domains and
   * the `apple-app-site-association` served from that host, or iOS will not
   * offer the passkey.
   */
  WEBAUTHN_RP_ID?: string;

  /**
   * Extra accepted origins, comma separated. Android sends
   * `android:apk-key-hash:<base64>`, which cannot be derived from the domain.
   */
  WEBAUTHN_EXTRA_ORIGINS?: string;

  /**
   * Accepted `aud` values for Sign in with Apple, comma separated — the app's
   * bundle id, plus a Services ID if there is a web client. Absent ⇒ the Apple
   * route 404s.
   */
  APPLE_AUDIENCES?: string;

  /**
   * Fully-qualified Apple app ids for the Associated Domains file, comma
   * separated: `ABCDE12345.app.xrend`.
   *
   * Deliberately separate from `APPLE_AUDIENCES`, which holds sign-in audiences
   * and may contain a Services ID — that is not an app id, and deriving one from
   * the other would produce a file Apple silently ignores. Absent ⇒ the AASA
   * route 404s.
   */
  APPLE_APP_IDS?: string;

  /**
   * Android package name and SHA-256 signing-certificate fingerprints for
   * `assetlinks.json`, so passkeys work there too.
   *
   * Fingerprints are colon-separated hex, comma separated between certs. Absent
   * ⇒ the assetlinks route 404s.
   */
  ANDROID_PACKAGE_NAME?: string;
  ANDROID_CERT_FINGERPRINTS?: string;

  /**
   * Development only. When set, `POST /v1/auth/dev` mints a session for a
   * throwaway account so the seed script and local testing can run without an
   * authenticator. Never set this in production — it is a password.
   */
  DEV_AUTH_SECRET?: string;

  /**
   * Bearer token for the operator review routes under `/v1/operator`.
   *
   * These are how a post that reports pulled from circulation gets looked at by
   * a person and either restored or removed for good. Auto-hiding without them
   * is a one-way door: three accounts can bury anything, permanently, and nobody
   * can undo it.
   *
   * Absent ⇒ every operator route 404s, same as federation and passkeys. There is
   * no user-session path to these: the operator is whoever holds this secret, not
   * an account with a flag on it, because a flag on an account is one compromised
   * session away from being someone else's.
   *
   * `wrangler secret put OPERATOR_TOKEN`. Long and random — it is a password.
   */
  OPERATOR_TOKEN?: string;

  /**
   * RevenueCat REST API secret key (`sk_…`), for `POST /v1/subscription/refresh`
   * — 還原購買, and the recovery path when a webhook was lost.
   *
   * This and `REVENUECAT_WEBHOOK_SECRET` together turn subscriptions on. Either
   * absent ⇒ every `/v1/subscription` route 404s, same as federation, passkeys
   * and the operator routes, and nobody is entitled to anything. The free AI
   * quota does not depend on these — it only needs Gemini.
   *
   * `wrangler secret put REVENUECAT_SECRET_KEY`.
   */
  REVENUECAT_SECRET_KEY?: string;

  /**
   * The exact `Authorization` header value RevenueCat is configured to send to
   * `POST /v1/subscription/notifications`. Compared in constant time. Without
   * this check anyone could POST "this account subscribed".
   *
   * `wrangler secret put REVENUECAT_WEBHOOK_SECRET`. Long and random.
   */
  REVENUECAT_WEBHOOK_SECRET?: string;

  /** The RevenueCat entitlement id that means 幫忙付水費. Defaults to `water_bill`. */
  REVENUECAT_ENTITLEMENT?: string;

  /**
   * `true` ⇒ SANDBOX purchases grant the entitlement. For local development and
   * a TestFlight-facing staging instance only.
   *
   * Never set this in production. A sandbox receipt costs nothing to obtain, so
   * honouring one there is giving the paid feature away (invariant B6).
   */
  REVENUECAT_ALLOW_SANDBOX?: string;

  /**
   * `true` turns on best-effort OS wakes for 資訊提醒 (client-owned feed spec
   * §15.3): the `/v1/push` device routes, and a cron step that sends a
   * content-free wake through the Expo push service at most twice a Taipei day
   * per device.
   *
   * Anything else ⇒ every `/v1/push` route 404s and the cron step does nothing,
   * same as federation, passkeys and subscriptions. An explicit flag rather than
   * "on when the access token is set", because the access token is optional —
   * Expo only requires it once enhanced push security is switched on for the
   * project.
   */
  PUSH_WAKE_ENABLED?: string;

  /**
   * Expo push access token, sent as `Authorization: Bearer …` on every push and
   * receipt request. Required only if the Expo project has enhanced push
   * security on; harmless otherwise. `wrangler secret put EXPO_PUSH_ACCESS_TOKEN`.
   */
  EXPO_PUSH_ACCESS_TOKEN?: string;
}

export interface AppBindings {
  Bindings: Env;
  Variables: {
    /** Set by `requireSession`. Every authenticated route can rely on it. */
    userId: string;
    /**
     * Who is reading, or `null` for a guest. Set by `optionalSession`, which
     * the read routes use so browsing works without an account.
     *
     * Deliberately a second variable rather than widening `userId` to
     * `string | null`: the write routes are entitled to a non-null id, and
     * making them all re-check something `requireSession` already guaranteed
     * would be noise that eventually gets `!`-ed away.
     */
    viewerId: string | null;
    /**
     * 暴力模式 — whether this reader gets the uncooled imports.
     *
     * Set by both session middlewares (false for a guest) from the account
     * record they already read for `tokenEpoch`, so it costs nothing. Every
     * read path defaults to denying it: a route that forgets to pass it shows
     * less than it could rather than serving uncooled posts to somebody who
     * never asked.
     */
    violentMode: boolean;
    /**
     * The account's stored subscription, or `null` for none (and for a guest).
     *
     * Set by both session middlewares from the same account read — a LEFT JOIN
     * on the query that already fetches `tokenEpoch` — so checking it costs no
     * extra round trip (spec §3.7). This is the raw record; what it grants right
     * now is `subscriptionFor()`'s answer, which also applies expiry and the
     * sandbox rule.
     */
    subscription: SubscriptionRecord | null;
  };
}

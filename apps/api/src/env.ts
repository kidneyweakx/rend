export interface Env {
  /** The single bucket. Key layout is documented in `storage/keys.ts`. */
  REND_BUCKET: R2Bucket;
  /** HMAC key for anonymous session tokens. `wrangler secret put SESSION_SECRET`. */
  SESSION_SECRET: string;
  /** Gemini Flash model id, e.g. `gemini-flash-latest`. */
  GEMINI_MODEL?: string;
  /** Cloudflare AI Gateway `google-ai-studio` base URL. Absent ⇒ rules softener. */
  AI_GATEWAY_BASE_URL?: string;
  /** Absent ⇒ rules softener. */
  GEMINI_API_KEY?: string;

  /**
   * The public hostname this instance federates *out* as, e.g. `rend.example`.
   *
   * Absent ⇒ every ActivityPub route returns 404. Federation is off rather than
   * half-on: an actor served under the wrong host is worse than no actor.
   *
   * Does not affect ingest — pulling public posts in needs no identity of our
   * own, so the feed can fill up before this is set.
   */
  FEDIVERSE_DOMAIN?: string;

  /**
   * JSON array of hashtag sources to pull public posts from, e.g.
   * `[{"host":"mastodon.social","tag":"caturday","category":"cat_calories"}]`
   *
   * The operator declares which rend category a source maps to. Nothing here
   * guesses a category from the content — see rule 8.
   */
  FEDIVERSE_TAG_SOURCES?: string;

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
   * Development only. When set, `POST /v1/auth/dev` mints a session for a
   * throwaway account so the seed script and local testing can run without an
   * authenticator. Never set this in production — it is a password.
   */
  DEV_AUTH_SECRET?: string;
}

export interface AppBindings {
  Bindings: Env;
  Variables: {
    /** Set by `requireSession`. Every authenticated route can rely on it. */
    userId: string;
  };
}

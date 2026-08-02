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
   * The public hostname this instance federates as, e.g. `rend.example`.
   *
   * Absent ⇒ every ActivityPub route returns 404 and the ingest cron does
   * nothing. Federation is off rather than half-on: an actor served under the
   * wrong host is worse than no actor.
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
}

export interface AppBindings {
  Bindings: Env;
  Variables: {
    /** Set by `requireSession`. Every authenticated route can rely on it. */
    userId: string;
  };
}

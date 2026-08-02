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
}

export interface AppBindings {
  Bindings: Env;
  Variables: {
    /** Set by `requireSession`. Every authenticated route can rely on it. */
    userId: string;
  };
}

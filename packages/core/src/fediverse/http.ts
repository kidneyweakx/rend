// The one way the fediverse readers talk to the network.
//
// These readers run in two places: the Worker's ingest cron, and — since the
// device can fetch its own subscriptions — the phone. The two runtimes disagree
// about small things that matter here: `AbortSignal.timeout` is a Worker and
// Node built-in that Hermes does not ship, and a test wants to hand in its own
// `fetch` rather than patch a global. So the readers never call `fetch`
// directly; they call this, and this takes the fetch as an argument.
//
// The timeout covers the body as well as the headers. A server that answers
// promptly and then trickles a four-megabyte outbox one byte a second is as
// stuck as one that never answers, and on a phone it is also a battery drain.

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface FediverseReadOptions {
  /** Defaults to the global `fetch`, resolved at call time so tests can swap it. */
  fetch?: FetchLike;
  /** Per request, headers and body together. */
  timeoutMs?: number;
}

export const FEDIVERSE_USER_AGENT = 'xrend/0.1 (+fediverse ingest)';

const DEFAULT_TIMEOUT_MS = 8000;

export type FetchedText =
  | { ok: true; status: number; text: string }
  /** `status` 0 means we never got an HTTP answer at all. */
  | { ok: false; status: number };

/**
 * GET a URL and read the whole body, or report the status that stopped us.
 *
 * `maxBytes` is checked against the declared length before reading and against
 * the actual length after — a server can lie in `content-length`, and one that
 * omits it entirely is the common case.
 */
export async function fetchText(
  url: string,
  headers: Record<string, string>,
  options: FediverseReadOptions & { maxBytes?: number } = {}
): Promise<FetchedText> {
  const doFetch = options.fetch ?? globalThis.fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? DEFAULT_TIMEOUT_MS);

  try {
    const response = await doFetch(url, {
      headers: { 'user-agent': FEDIVERSE_USER_AGENT, ...headers },
      redirect: 'follow',
      signal: controller.signal,
    });
    if (!response.ok) return { ok: false, status: response.status };

    const limit = options.maxBytes;
    if (limit !== undefined) {
      const declared = Number.parseInt(response.headers.get('content-length') ?? '', 10);
      if (Number.isFinite(declared) && declared > limit) return { ok: false, status: 413 };
    }

    const text = await response.text();
    if (limit !== undefined && text.length > limit) return { ok: false, status: 413 };
    return { ok: true, status: response.status, text };
  } catch {
    return { ok: false, status: 0 };
  } finally {
    clearTimeout(timer);
  }
}

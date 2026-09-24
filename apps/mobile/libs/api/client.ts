// The only place that talks to the API.
//
// Every response is parsed through the valibot schema from @repo/core before it
// reaches a screen. If the server ships a shape we do not expect, the screen
// gets a real error instead of a half-built object that renders as `undefined`
// (rule 8). The API validates the same schemas on the way in, so the two sides
// cannot drift silently.

import { ErrorResponseSchema } from '@repo/core';
import * as v from 'valibot';

const BASE_URL = (process.env.EXPO_PUBLIC_API_URL ?? 'http://localhost:8787').replace(/\/+$/, '');

const REQUEST_TIMEOUT_MS = 8000;

/** Error codes the UI maps onto `error.<code>` i18n keys. */
export type ApiErrorCode =
  | 'too_hot'
  | 'night_snack'
  | 'rate_limited'
  | 'unauthorized'
  | 'not_found'
  | 'offline'
  | 'unknown';

export class ApiError extends Error {
  constructor(
    readonly code: ApiErrorCode,
    message: string,
    readonly status?: number
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

function codeFor(status: number, raw: string | undefined): ApiErrorCode {
  if (
    raw === 'too_hot' ||
    raw === 'night_snack' ||
    raw === 'rate_limited' ||
    raw === 'unauthorized' ||
    raw === 'not_found'
  ) {
    return raw;
  }
  if (status === 429) return 'rate_limited';
  if (status === 401) return 'unauthorized';
  if (status === 404) return 'not_found';
  return 'unknown';
}

export interface RequestOptions<TSchema extends v.GenericSchema> {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
  token?: string | null;
  /** Omit for endpoints that return no body. */
  schema?: TSchema;
  signal?: AbortSignal;
}

/**
 * Called when the server rejects a token this device believed was good — after
 * a secret rotation, say. Wired up in `libs/api/session.ts`; `client.ts` cannot
 * import it directly without a cycle.
 */
let onUnauthorized: (() => void) | null = null;

export function setUnauthorizedHandler(handler: () => void): void {
  onUnauthorized = handler;
}

/**
 * The caller's cancellation *and* the timeout, never one instead of the other.
 *
 * This used to be `signal ?? AbortSignal.timeout(...)`, which quietly dropped
 * the timeout for every call that passed a signal — which is every call that
 * cancels on unmount, i.e. most of them. A request that then stalled rather
 * than failed never settled, and the screen sat on its loading state forever
 * with nothing to retry and no error to show. That is exactly what a TestFlight
 * build pointed at `localhost` does, because iOS stalls a local connection the
 * app has no permission for instead of refusing it.
 *
 * Written by hand rather than with `AbortSignal.any`, which Hermes does not
 * reliably have.
 */
function withTimeout(signal: AbortSignal | undefined): AbortSignal {
  const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  if (!signal) return timeout;
  if (signal.aborted) return signal;

  const controller = new AbortController();
  const abort = () => controller.abort();
  signal.addEventListener('abort', abort, { once: true });
  timeout.addEventListener('abort', abort, { once: true });
  return controller.signal;
}

export async function apiRequest<TSchema extends v.GenericSchema>(
  path: string,
  { method = 'GET', body, token, schema, signal }: RequestOptions<TSchema> = {}
): Promise<v.InferOutput<TSchema>> {
  const headers: Record<string, string> = {};
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (token) headers.authorization = `Bearer ${token}`;

  let response: Response;
  try {
    response = await fetch(`${BASE_URL}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: withTimeout(signal),
    });
  } catch {
    // DNS failure, timeout, airplane mode — all the same to the user.
    throw new ApiError('offline', 'Could not reach the server.');
  }

  if (!response.ok) {
    const parsed = v.safeParse(ErrorResponseSchema, await response.json().catch(() => null));
    const code = parsed.success ? parsed.output.error.code : undefined;
    const message = parsed.success ? parsed.output.error.message : `HTTP ${response.status}`;
    const resolved = codeFor(response.status, code);

    // A stored token the server no longer accepts would otherwise fail every
    // request forever, across restarts — the token is schema-valid, so nothing
    // else would ever discard it.
    if (resolved === 'unauthorized') onUnauthorized?.();

    throw new ApiError(resolved, message, response.status);
  }

  if (!schema) return undefined as v.InferOutput<TSchema>;

  const parsed = v.safeParse(schema, await response.json().catch(() => null));
  if (!parsed.success) {
    throw new ApiError('unknown', `The server sent something ${path} did not expect.`);
  }
  return parsed.output;
}

/**
 * For route groups the server 404s *as a whole* when the instance has not
 * configured them — federation, passkeys, 訂閱. There, 404 is not an error to
 * draw: it is "this feature does not exist here", and the caller hides the UI.
 *
 * Only use this on a route whose 404 can mean nothing else. Every other error
 * still throws, so an outage is never mistaken for an absent feature.
 */
export async function featureAbsentOn404<T>(request: Promise<T>): Promise<T | null> {
  try {
    return await request;
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return null;
    throw error;
  }
}

export { BASE_URL };

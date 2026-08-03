import type { Context } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import type { ErrorResponse } from '@repo/core';

/**
 * Every failure the API returns on purpose. Anything else becomes a 500 with
 * code `internal` in `onError` — the client renders a real error state either
 * way, never a placeholder (rule 8).
 */
export class ApiError extends Error {
  constructor(
    readonly status: ContentfulStatusCode,
    readonly code: string,
    message: string
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export function errorBody(code: string, message: string): ErrorResponse {
  return { error: { code, message } };
}

export function fail(c: Context, status: ContentfulStatusCode, code: string, message: string) {
  return c.json(errorBody(code, message), status);
}

export const badRequest = (message: string) => new ApiError(400, 'bad_request', message);
export const unauthorized = (message = 'Missing or invalid session token.') =>
  new ApiError(401, 'unauthorized', message);
export const forbidden = (message: string) => new ApiError(403, 'forbidden', message);
export const notFound = (message: string) => new ApiError(404, 'not_found', message);

/**
 * 422 `too_hot` — the draft would start a fight, so there is no publish path.
 * The app turns this into the 「算了啦」 button; the server enforces it so a
 * modified client cannot post around the check.
 */
export const tooHot = (message: string) => new ApiError(422, 'too_hot', message);

/** 409 `night_snack` — after 23:00 only 食物和平條約 is accepted. */
export const nightSnackOnly = (message: string) => new ApiError(409, 'night_snack', message);

/**
 * 429 `rate_limited` — slow down.
 *
 * On brand, as it happens: an app whose whole premise is that you do not need
 * to keep posting can afford to be unapologetic about asking someone to wait.
 */
export const rateLimited = (message: string) => new ApiError(429, 'rate_limited', message);

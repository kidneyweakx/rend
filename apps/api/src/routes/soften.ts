import { SoftenInputSchema } from '@repo/core';
import type { SoftenResult } from '@repo/core';
import { Hono } from 'hono';
import { softenerFor } from '../ai/softener';
import type { AppBindings } from '../env';
import { requireSession } from '../session';
import { validate } from './validate';

export const softenRoutes = new Hono<AppBindings>();

softenRoutes.use('*', requireSession);

/**
 * `POST /v1/soften` — what the compose screen calls, debounced, to upgrade its
 * local preview to whatever the server would actually store.
 *
 * The app renders the local `soften()` result immediately on every keystroke and
 * swaps in this response when it arrives. With the rule softener the two are
 * identical; once Gemini Flash is wired up this is where the better rewrite
 * comes from, and `engine` tells the UI which one it is looking at.
 */
softenRoutes.post('/', validate('json', SoftenInputSchema), async (c) => {
  const { text } = c.req.valid('json');
  const result: SoftenResult = await softenerFor(c.env).soften(text);
  return c.json(result);
});

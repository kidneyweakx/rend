import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { logger } from 'hono/logger';
import type { AppBindings } from './env';
import { ApiError, errorBody } from './http';
import { feedRoutes } from './routes/feed';
import { postRoutes } from './routes/posts';
import { sessionRoutes } from './routes/session';
import { softenRoutes } from './routes/soften';

const app = new Hono<AppBindings>();

app.use('*', logger());
// The client is a native app, so there is no browser origin to lock down; the
// session token is the access control.
app.use('/v1/*', cors({ origin: '*', allowHeaders: ['authorization', 'content-type'] }));

app.get('/health', (c) => c.json({ ok: true }));

app.route('/v1/session', sessionRoutes);
app.route('/v1/posts', postRoutes);
app.route('/v1/feed', feedRoutes);
app.route('/v1/soften', softenRoutes);

app.notFound((c) => c.json(errorBody('not_found', 'No route here.'), 404));

app.onError((error, c) => {
  if (error instanceof ApiError) {
    return c.json(errorBody(error.code, error.message), error.status);
  }
  console.error('unhandled', error);
  return c.json(errorBody('internal', 'Something broke on our side.'), 500);
});

export default app;

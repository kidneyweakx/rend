import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { logger } from 'hono/logger';
import type { AppBindings, Env } from './env';
import { runIngest } from './fediverse/bootstrap';
import { ApiError, errorBody } from './http';
import { accountRoutes } from './routes/account';
import { authRoutes } from './routes/auth';
import { fediverseRoutes } from './routes/fediverse';
import { feedRoutes } from './routes/feed';
import { moderationRoutes } from './routes/moderation';
import { operatorRoutes } from './routes/operator';
import { postRoutes } from './routes/posts';
import { searchRoutes } from './routes/search';
import { sessionRoutes } from './routes/session';
import { softenRoutes } from './routes/soften';
import { wellKnownRoutes } from './routes/well-known';
import { topicRoutes } from './routes/topics';

const app = new Hono<AppBindings>();

app.use('*', logger());
// The client is a native app, so there is no browser origin to lock down; the
// session token is the access control.
app.use('/v1/*', cors({ origin: '*', allowHeaders: ['authorization', 'content-type'] }));

app.get('/health', (c) => c.json({ ok: true }));

app.route('/v1/auth', authRoutes);
app.route('/v1/account', accountRoutes);
app.route('/v1/session', sessionRoutes);
app.route('/v1/posts', postRoutes);
app.route('/v1/feed', feedRoutes);
app.route('/v1/topics', topicRoutes);
app.route('/v1/search', searchRoutes);
app.route('/v1/moderation', moderationRoutes);
// Operator review. Bearer-secret authenticated, not session authenticated, and
// 404s entirely without OPERATOR_TOKEN — see routes/operator.ts.
app.route('/v1/operator', operatorRoutes);
app.route('/v1/soften', softenRoutes);

// Server-to-server. Mounted at the root because WebFinger's path is fixed by
// spec, and authenticated by HTTP Signature rather than by session token.
app.route('/', fediverseRoutes);

// Platform association files. Also root-mounted — their paths are fixed by
// Apple and Google, and both must be unauthenticated.
app.route('/', wellKnownRoutes);

app.notFound((c) => c.json(errorBody('not_found', 'No route here.'), 404));

app.onError((error, c) => {
  if (error instanceof ApiError) {
    return c.json(errorBody(error.code, error.message), error.status);
  }
  console.error('unhandled', error);
  return c.json(errorBody('internal', 'Something broke on our side.'), 500);
});

export default {
  fetch: app.fetch,

  /**
   * Cron. Pulls a round of public fediverse posts so a new instance has a feed
   * before it has users. No-op unless `FEDIVERSE_TAG_SOURCES` is configured.
   */
  async scheduled(_event: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(
      runIngest(env).then((summary) => {
        // Logged rather than swallowed: a run that imported nothing because every
        // source 404'd should not look the same as a quiet one.
        console.log(
          `fediverse ingest: imported ${summary.imported} from ${summary.sources} source(s)` +
            `, skipped ${JSON.stringify(summary.skipped)}` +
            (summary.failures.length ? `, failures: ${summary.failures.join('; ')}` : '')
        );
      })
    );
  },
} satisfies ExportedHandler<Env>;

import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { logger } from 'hono/logger';
import type { AppBindings, Env } from './env';
import { runIngest } from './fediverse/bootstrap';
import { runWakes } from './push/wake';
import { evictColdBodies } from './storage/posts';
import { storeFor } from './storage/store';
import { ApiError, errorBody } from './http';
import { accountRoutes } from './routes/account';
import { authRoutes } from './routes/auth';
import { directoryRoutes } from './routes/directory';
import { fediverseRoutes } from './routes/fediverse';
import { feedRoutes } from './routes/feed';
import { linkRoutes } from './routes/links';
import { moderationRoutes } from './routes/moderation';
import { operatorRoutes } from './routes/operator';
import { postRoutes } from './routes/posts';
import { pushRoutes } from './routes/push';
import { searchRoutes } from './routes/search';
import { sessionRoutes } from './routes/session';
import { softenRoutes } from './routes/soften';
import { sourceRoutes } from './routes/sources';
import { subscriptionRoutes } from './routes/subscription';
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
// 聯邦訂閱: what someone chose to read, and the directory they chose it from.
app.route('/v1/sources', sourceRoutes);
app.route('/v1/directory', directoryRoutes);
// 連結帳號: publishing to an account somewhere else. 404s entirely without
// MASTODON_LINK_REDIRECT_URI — see routes/links.ts.
app.route('/v1/links', linkRoutes);
app.route('/v1/search', searchRoutes);
app.route('/v1/moderation', moderationRoutes);
// Operator review. Bearer-secret authenticated, not session authenticated, and
// 404s entirely without OPERATOR_TOKEN — see routes/operator.ts.
app.route('/v1/operator', operatorRoutes);
app.route('/v1/soften', softenRoutes);
// 訂閱（幫忙付水費）. The webhook in here is secret-authenticated, not session
// authenticated, and the whole group 404s without RevenueCat configured — see
// routes/subscription.ts.
app.route('/v1/subscription', subscriptionRoutes);
// 資訊提醒: device tokens for content-free OS wakes. Signed-in only, and the
// whole group 404s without PUSH_WAKE_ENABLED — see routes/push.ts.
app.route('/v1/push', pushRoutes);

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
   * Cron. Three jobs, each independent of the others' success.
   *
   * Pulls a round of public fediverse posts so a new instance has a feed before
   * it has users, and keeps everyone's subscriptions filled after that. No-op
   * while `FEDIVERSE_SOURCES` is empty and nobody has subscribed.
   *
   * Then drops post bodies that fell outside the hot window. That is what keeps
   * D1 — which has a ceiling — from growing at a rate other people's servers
   * decide. It is deliberately not chained onto the ingest: a run where every
   * source 404s is still a run where yesterday's bodies should be evicted.
   *
   * And, inside the two Taipei wake windows, sends each eligible signed-in
   * device a content-free wake (push/wake.ts). No-op without PUSH_WAKE_ENABLED.
   */
  async scheduled(_event: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(
      runIngest(env).then((summary) => {
        // Logged rather than swallowed: a run that imported nothing because every
        // source 404'd should not look the same as a quiet one, and a run that
        // left subscriptions unserved has to say how many.
        console.log(
          `fediverse ingest: imported ${summary.imported} from ${summary.sources} source(s)` +
            (summary.deferred ? `, deferred ${summary.deferred}` : '') +
            (summary.backingOff ? `, backing off ${summary.backingOff}` : '') +
            (summary.withdrawn ? `, withdrew ${summary.withdrawn}` : '') +
            (summary.updated ? `, updated ${summary.updated}` : '') +
            `, skipped ${JSON.stringify(summary.skipped)}` +
            (summary.failures.length ? `, failures: ${summary.failures.join('; ')}` : '')
        );
      })
    );

    ctx.waitUntil(
      evictColdBodies(storeFor(env), Date.now()).then((evicted) => {
        if (evicted > 0) console.log(`hot window: evicted ${evicted} post ${evicted === 1 ? 'body' : 'bodies'}`);
      })
    );

    ctx.waitUntil(
      runWakes(env, (input, init) => fetch(input, init), Date.now()).then((summary) => {
        if (!summary) return;
        const { slot, woken, disabled, failed, deferred, receipts } = summary;
        if (woken + disabled + failed + deferred + receipts === 0) return;
        // Deferred is logged, not swallowed: a window that ends with devices
        // still waiting looks exactly like a quiet one otherwise.
        console.log(
          `push wakes${slot ? ` (${slot})` : ''}: woke ${woken}, disabled ${disabled}, failed ${failed}` +
            (deferred ? `, deferred ${deferred}` : '') +
            (receipts ? `, read ${receipts} receipt(s)` : '')
        );
      })
    );
  },
} satisfies ExportedHandler<Env>;

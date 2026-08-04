// The ActivityPub surface. Server-to-server, so none of it uses the app's
// session middleware — inbound authenticity comes from HTTP Signatures instead.
//
// Mounted at the root because WebFinger's path is fixed by spec.
//
// Every route 404s when `FEDIVERSE_DOMAIN` is unset. Federation is all-or-
// nothing: an actor served under a hostname that does not match its own ids is
// something other servers will fetch, cache, and then be unable to talk to.

import { handleFor } from '@repo/core';
import { Hono, type Context } from 'hono';
import type { AppBindings } from '../env';
import { acceptActivity, noteObject, personActor } from '../fediverse/actor';
import { ACTIVITY_JSON, actorId, fediverseConfig, preferredUsername } from '../fediverse/config';
import { deliverToInbox } from '../fediverse/deliver';
import { ensureKeyPair, keyIdFor } from '../fediverse/keys';
import { verifySignature } from '../fediverse/signature';
import { notFound } from '../http';
import {
  addFollower,
  countFollowers,
  findIngestedPost,
  forgetIngested,
  removeFollower,
} from '../storage/fediverse';
import { isPostId } from '../storage/keys';
import { deletePost, getPost } from '../storage/posts';
import { deleteReportsFor } from '../storage/moderation';
import { deleteReactionsFor } from '../storage/reactions';
import { unlinkTopics } from '../storage/topics';
import { getUser, userIdForUsername } from '../storage/users';

export const fediverseRoutes = new Hono<AppBindings>();

const ACTOR_SUMMARY = '在 xrend 上軟爛。貼文都經過降溫。';

/** JSON-LD needs the activity content type, not `application/json`. */
function activityJson(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    headers: { 'content-type': `${ACTIVITY_JSON}; charset=utf-8` },
  });
}

/** `GET /.well-known/webfinger?resource=acct:u123@xrend.example` */
fediverseRoutes.get('/.well-known/webfinger', async (c) => {
  const config = fediverseConfig(c.env);
  if (!config) throw notFound('Federation is not enabled on this instance.');

  const resource = c.req.query('resource') ?? '';
  const match = /^acct:([^@]+)@(.+)$/.exec(resource);
  if (!match?.[1] || match[2] !== config.domain) {
    throw notFound('No account matches that resource.');
  }

  const userId = await userIdForUsername(c.env.XREND_BUCKET, match[1]);
  if (!userId) throw notFound('No account matches that resource.');

  return new Response(
    JSON.stringify({
      subject: `acct:${match[1]}@${config.domain}`,
      aliases: [actorId(config, userId)],
      links: [
        {
          rel: 'self',
          type: ACTIVITY_JSON,
          href: actorId(config, userId),
        },
      ],
    }),
    { headers: { 'content-type': 'application/jrd+json; charset=utf-8' } }
  );
});

/** `GET /ap/users/:username` — the Person document. */
fediverseRoutes.get('/ap/users/:username', async (c) => {
  const config = fediverseConfig(c.env);
  if (!config) throw notFound('Federation is not enabled on this instance.');

  const userId = await userIdForUsername(c.env.XREND_BUCKET, c.req.param('username'));
  if (!userId) throw notFound('No such actor.');

  const { publicKeyPem } = await ensureKeyPair(c.env.XREND_BUCKET, userId);
  return activityJson(
    personActor(config, {
      userId,
      displayName: handleFor(userId),
      publicKeyPem,
      summary: ACTOR_SUMMARY,
    })
  );
});

fediverseRoutes.get('/ap/users/:username/followers', async (c) => {
  const config = fediverseConfig(c.env);
  if (!config) throw notFound('Federation is not enabled on this instance.');

  const userId = await userIdForUsername(c.env.XREND_BUCKET, c.req.param('username'));
  if (!userId) throw notFound('No such actor.');

  const id = `${actorId(config, userId)}/followers`;
  return activityJson({
    '@context': 'https://www.w3.org/ns/activitystreams',
    id,
    type: 'OrderedCollection',
    totalItems: await countFollowers(c.env.XREND_BUCKET, userId),
    // Deliberately not enumerated. Who follows you is nobody else's business,
    // and xrend has no follower list in its own UI either.
    orderedItems: [],
  });
});

/** `GET /ap/posts/:id` — one Note, for servers resolving a link. */
fediverseRoutes.get('/ap/posts/:id', async (c) => {
  const config = fediverseConfig(c.env);
  if (!config) throw notFound('Federation is not enabled on this instance.');

  const id = c.req.param('id');
  if (!isPostId(id)) throw notFound('No such note.');

  const post = await getPost(c.env.XREND_BUCKET, id);
  // A post that came in over the fediverse is not ours to re-publish as our own
  // note — the original already has an id on its home server.
  if (!post || post.remote) throw notFound('No such note.');

  return activityJson({ '@context': 'https://www.w3.org/ns/activitystreams', ...noteObject(config, post) });
});

interface InboxActivity {
  type?: string;
  actor?: string;
  object?: unknown;
}

function objectId(object: unknown): string | null {
  if (typeof object === 'string') return object;
  if (object && typeof object === 'object') {
    const id = (object as { id?: unknown }).id;
    if (typeof id === 'string') return id;
  }
  return null;
}

/**
 * The shared inbox. `POST /ap/inbox` and `POST /ap/users/:username/inbox` both
 * land here — Mastodon uses whichever the actor advertised.
 */
async function handleInbox(c: Context<AppBindings>) {
  const config = fediverseConfig(c.env);
  if (!config) throw notFound('Federation is not enabled on this instance.');

  const rawBody = await c.req.text();
  const sender = await verifySignature(c.req.raw, rawBody);
  if (!sender) {
    return c.json({ error: { code: 'bad_signature', message: 'Signature did not verify.' } }, 401);
  }

  let activity: InboxActivity;
  try {
    activity = JSON.parse(rawBody) as InboxActivity;
  } catch {
    return c.json({ error: { code: 'bad_request', message: 'Body is not JSON.' } }, 400);
  }

  // The signature proves who sent the request; this checks they are not claiming
  // to act for somebody else.
  if (activity.actor && activity.actor !== sender.actorId) {
    return c.json({ error: { code: 'forbidden', message: 'Actor does not match signature.' } }, 403);
  }

  const bucket = c.env.XREND_BUCKET;

  switch (activity.type) {
    case 'Follow': {
      const target = objectId(activity.object);
      const username = target?.split('/').pop();
      const userId = username ? await userIdForUsername(bucket, username) : null;
      if (!userId || !target || target !== actorId(config, userId)) {
        return c.json({ error: { code: 'not_found', message: 'No such actor.' } }, 404);
      }

      await addFollower(bucket, userId, {
        actorId: sender.actorId,
        inbox: sender.inbox,
        sharedInbox: sender.sharedInbox,
        handle: sender.handle,
        followedAt: Date.now(),
      });

      // Accept out of band — the follow is already recorded, and a slow remote
      // inbox should not hold this response open.
      const { privateKeyPem } = await ensureKeyPair(bucket, userId);
      const accept = acceptActivity(config, userId, activity as Record<string, unknown>);
      const inbox = sender.inbox ?? sender.sharedInbox;
      if (inbox) {
        c.executionCtx.waitUntil(
          deliverToInbox(inbox, accept, keyIdFor(config.origin, userId), privateKeyPem).catch(
            (error: unknown) => console.error(`Accept delivery failed: ${String(error)}`)
          )
        );
      }
      return c.body(null, 202);
    }

    case 'Undo': {
      const inner = activity.object as InboxActivity | undefined;
      if (inner?.type !== 'Follow') return c.body(null, 202);

      const target = objectId(inner.object);
      const username = target?.split('/').pop();
      const userId = username ? await userIdForUsername(bucket, username) : null;
      if (userId) await removeFollower(bucket, userId, sender.actorId);
      return c.body(null, 202);
    }

    case 'Delete': {
      // An author deleting their post upstream must delete the copy we ingested.
      const target = objectId(activity.object);
      if (!target) return c.body(null, 202);

      const postId = await findIngestedPost(bucket, target);
      if (!postId) return c.body(null, 202);

      const post = await getPost(bucket, postId);
      // Only the account that wrote it may retract it.
      if (post?.remote && post.remote.objectId === target) {
        await deletePost(bucket, post);
        await deleteReactionsFor(bucket, postId);
        await deleteReportsFor(bucket, postId);
        await unlinkTopics(bucket, postId, post.topics ?? []);
      }
      await forgetIngested(bucket, target);
      return c.body(null, 202);
    }

    default:
      // Everything else is accepted and ignored. xrend has no replies, no boosts
      // and no likes, so there is nothing for a Create, Announce or Like to do.
      return c.body(null, 202);
  }
}

fediverseRoutes.post('/ap/inbox', handleInbox);
fediverseRoutes.post('/ap/users/:username/inbox', handleInbox);

/** The address Settings shows, or `null` when this instance does not federate. */
export function fediverseHandleFor(env: AppBindings['Bindings'], userId: string): string | null {
  const config = fediverseConfig(env);
  return config ? `@${preferredUsername(userId)}@${config.domain}` : null;
}

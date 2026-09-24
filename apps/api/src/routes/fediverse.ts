// The ActivityPub surface. Server-to-server, so none of it uses the app's
// session middleware — inbound authenticity comes from HTTP Signatures instead.
//
// Mounted at the root because WebFinger's path is fixed by spec.
//
// Every route 404s when `FEDIVERSE_DOMAIN` is unset. Federation is all-or-
// nothing: an actor served under a hostname that does not match its own ids is
// something other servers will fetch, cache, and then be unable to talk to.

import { storeFor } from '../storage/store';
import { handleFor } from '@repo/core';
import { Hono, type Context } from 'hono';
import type { AppBindings } from '../env';
import { acceptActivity, noteActivity, noteObject, personActor } from '../fediverse/actor';
import { ACTIVITY_JSON, actorId, fediverseConfig, preferredUsername } from '../fediverse/config';
import { deliverToInbox } from '../fediverse/deliver';
import { ensureKeyPair, keyIdFor } from '../fediverse/keys';
import { verifySignature } from '../fediverse/signature';
import { notFound } from '../http';
import { isAuthoredBy, readUpdatedObject, withdrawActor } from '../fediverse/inbound';
import { applyUpstream, withdrawImported } from '../fediverse/reconcile';
import {
  addFollower,
  countFollowers,
  findIngestedPost,
  removeFollower,
} from '../storage/fediverse';
import { isPostId } from '../storage/keys';
import { getPost, listOutboxPosts } from '../storage/posts';
import { anyViolentMode, getUser, userIdForUsername } from '../storage/users';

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

  const userId = await userIdForUsername(storeFor(c.env), match[1]);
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

  const userId = await userIdForUsername(storeFor(c.env), c.req.param('username'));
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

  const userId = await userIdForUsername(storeFor(c.env), c.req.param('username'));
  if (!userId) throw notFound('No such actor.');

  const id = `${actorId(config, userId)}/followers`;
  return activityJson({
    '@context': 'https://www.w3.org/ns/activitystreams',
    id,
    type: 'OrderedCollection',
    totalItems: await countFollowers(storeFor(c.env), userId),
    // Deliberately not enumerated. Who follows you is nobody else's business,
    // and xrend has no follower list in its own UI either.
    orderedItems: [],
  });
});

/** Items per outbox page. Mastodon's own page size. */
const OUTBOX_PAGE = 20;

/**
 * `GET /ap/users/:username/outbox` — the Person document advertises this, so it
 * has to answer; a dangling `outbox` link is something remote servers fetch,
 * fail on, and then treat the whole actor as broken.
 *
 * The collection is a summary pointing at its first page; `?page=true` (plus
 * `&cursor=` to continue) is the page, as `Create` activities built by the same
 * `noteActivity` delivery uses — so a server backfilling from here sees the
 * notes it would have been pushed. D1 only; see `listOutboxPosts` for why the
 * hot window bounds what is listed and why `totalItems` says so.
 */
fediverseRoutes.get('/ap/users/:username/outbox', async (c) => {
  const config = fediverseConfig(c.env);
  if (!config) throw notFound('Federation is not enabled on this instance.');

  const store = storeFor(c.env);
  const userId = await userIdForUsername(store, c.req.param('username'));
  if (!userId) throw notFound('No such actor.');

  const id = `${actorId(config, userId)}/outbox`;
  const cursorParam = c.req.query('cursor');
  const cursor = cursorParam && isPostId(cursorParam) ? cursorParam : undefined;
  const window = await listOutboxPosts(store, userId, OUTBOX_PAGE, cursor);

  if (c.req.query('page') === undefined) {
    return activityJson({
      '@context': 'https://www.w3.org/ns/activitystreams',
      id,
      type: 'OrderedCollection',
      totalItems: window.total,
      first: `${id}?page=true`,
    });
  }

  const pageId = cursor ? `${id}?page=true&cursor=${cursor}` : `${id}?page=true`;
  return activityJson({
    '@context': 'https://www.w3.org/ns/activitystreams',
    id: pageId,
    type: 'OrderedCollectionPage',
    partOf: id,
    totalItems: window.total,
    orderedItems: window.posts.map((post) => {
      const { '@context': _context, ...activity } = noteActivity(config, post);
      return activity;
    }),
    ...(window.nextCursor ? { next: `${id}?page=true&cursor=${window.nextCursor}` } : {}),
  });
});

/** `GET /ap/posts/:id` — one Note, for servers resolving a link. */
fediverseRoutes.get('/ap/posts/:id', async (c) => {
  const config = fediverseConfig(c.env);
  if (!config) throw notFound('Federation is not enabled on this instance.');

  const id = c.req.param('id');
  if (!isPostId(id)) throw notFound('No such note.');

  const post = await getPost(storeFor(c.env), id);
  // A post that came in over the fediverse is not ours to re-publish as our own
  // note — the original already has an id on its home server.
  // Nor is a hidden one: automatic hiding is pending review, and a Note served
  // while it waits is a copy the restore/delete decision can no longer reach.
  if (!post || post.remote || post.hiddenAt) throw notFound('No such note.');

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
  const store = storeFor(c.env);

  switch (activity.type) {
    case 'Follow': {
      const target = objectId(activity.object);
      const username = target?.split('/').pop();
      const userId = username ? await userIdForUsername(store, username) : null;
      if (!userId || !target || target !== actorId(config, userId)) {
        return c.json({ error: { code: 'not_found', message: 'No such actor.' } }, 404);
      }

      await addFollower(store, userId, {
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
      const userId = username ? await userIdForUsername(store, username) : null;
      if (userId) await removeFollower(store, userId, sender.actorId);
      return c.body(null, 202);
    }

    case 'Delete': {
      const target = objectId(activity.object);
      if (!target) return c.body(null, 202);
      const now = Date.now();

      // The account itself going away: everything we imported from it goes too.
      // Only the signer can be the subject — an actor cannot delete another.
      if (target === sender.actorId) {
        await withdrawActor(store, sender, now);
        return c.body(null, 202);
      }

      // An author deleting their post upstream must delete the copy we ingested.
      const postId = await findIngestedPost(bucket, target);
      if (!postId) return c.body(null, 202);

      const post = await getPost(store, postId);
      // Only the account that wrote it may retract it — see `isAuthoredBy` for
      // why a valid signature alone is not that.
      if (!post) {
        // A marker left by a partial cleanup: nothing to delete, and nothing
        // that makes the sender's claim to it checkable. Leave it for the poll.
        return c.body(null, 202);
      }
      if (!isAuthoredBy(sender, post)) {
        return c.json(
          { error: { code: 'forbidden', message: 'Only the author may delete this.' } },
          403
        );
      }
      await withdrawImported(store, post, now);
      return c.body(null, 202);
    }

    case 'Update': {
      // An author editing a post we imported. The edit goes through the same
      // door the original did: if the new form would not have been let in, the
      // copy is removed; otherwise its words are replaced with the new ones,
      // cooled the same way.
      const target = objectId(activity.object);
      if (!target || typeof activity.object !== 'object') return c.body(null, 202);

      const postId = await findIngestedPost(bucket, target);
      if (!postId) return c.body(null, 202);
      const post = await getPost(store, postId);
      if (!post) return c.body(null, 202);
      if (!isAuthoredBy(sender, post)) {
        return c.json(
          { error: { code: 'forbidden', message: 'Only the author may edit this.' } },
          403
        );
      }

      const now = Date.now();
      const reading = readUpdatedObject(activity.object, post, sender);
      if (reading.kind === 'ignored') return c.body(null, 202);
      if (reading.kind === 'refused') {
        await withdrawImported(store, post, now);
        return c.body(null, 202);
      }
      // The same rule ingest uses: uncooled content only while somebody asked.
      const allowRaw = await anyViolentMode(store);
      await applyUpstream(store, post, reading.note, { allowRaw, now });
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

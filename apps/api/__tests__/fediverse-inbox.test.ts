// The inbox, end to end: signed requests through the real route.
//
// What these pin down is authorisation, not signature checking — that is
// `fediverse-signature.test.ts`. A valid signature says who sent a request; the
// question here is whether that sender may delete or rewrite the post it names.
// The check that used to stand here compared a post's object id with the id it
// had just been looked up by, so any server that could sign anything could
// delete anything we had imported.

import { analyzeHeat, remoteAuthorId } from '@repo/core';
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { Hono } from 'hono';
import type { AppBindings, Env } from '../src/env';
import { ApiError, errorBody } from '../src/http';
import { preferredUsername } from '../src/fediverse/config';
import { signRequest } from '../src/fediverse/signature';
import { fediverseRoutes } from '../src/routes/fediverse';
import { findIngested, markIngested } from '../src/storage/fediverse';
import { createPostId, getPost, hidePost, putPost, type StoredPost } from '../src/storage/posts';
import { createUser } from '../src/storage/users';
import { createFakeStore } from './fake-d1';

const DOMAIN = 'xrend.example';
const INBOX = `https://${DOMAIN}/ap/inbox`;
const NOW = Date.now();

interface Actor {
  id: string;
  keyId: string;
  username: string;
  publicKeyPem: string;
  privateKeyPem: string;
}

function pem(der: ArrayBuffer, label: string): string {
  let binary = '';
  for (const byte of new Uint8Array(der)) binary += String.fromCharCode(byte);
  return `-----BEGIN ${label}-----\n${btoa(binary).replace(/(.{64})/g, '$1\n').trim()}\n-----END ${label}-----\n`;
}

async function makeActor(origin: string, username: string): Promise<Actor> {
  const pair = (await crypto.subtle.generateKey(
    {
      name: 'RSASSA-PKCS1-v1_5',
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: 'SHA-256',
    },
    true,
    ['sign', 'verify']
  )) as CryptoKeyPair;
  const id = `${origin}/users/${username}`;
  return {
    id,
    keyId: `${id}#main-key`,
    username,
    publicKeyPem: pem(
      (await crypto.subtle.exportKey('spki', pair.publicKey)) as ArrayBuffer,
      'PUBLIC KEY'
    ),
    privateKeyPem: pem(
      (await crypto.subtle.exportKey('pkcs8', pair.privateKey)) as ArrayBuffer,
      'PRIVATE KEY'
    ),
  };
}

const realFetch = globalThis.fetch;
let actors: Actor[] = [];
let store: ReturnType<typeof createFakeStore>;
let env: Env;

function app(): Hono<AppBindings> {
  const instance = new Hono<AppBindings>();
  instance.onError((error, c) => {
    if (error instanceof ApiError) return c.json(errorBody(error.code, error.message), error.status);
    throw error;
  });
  instance.route('/', fediverseRoutes);
  return instance;
}

beforeEach(() => {
  store = createFakeStore();
  env = {
    XREND_BUCKET: store.bucket,
    XREND_DB: store.db,
    SESSION_SECRET: 'test-secret',
    FEDIVERSE_DOMAIN: DOMAIN,
  };
  actors = [];
  // Serve whichever actor document the key id points at.
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input : input.url);
    const actor = actors.find((candidate) => candidate.id === `${url.origin}${url.pathname}`);
    if (!actor) return new Response('gone', { status: 410 });
    return new Response(
      JSON.stringify({
        id: actor.id,
        inbox: `${actor.id}/inbox`,
        preferredUsername: actor.username,
        publicKey: { id: actor.keyId, owner: actor.id, publicKeyPem: actor.publicKeyPem },
      }),
      { headers: { 'content-type': 'application/activity+json' } }
    );
  }) as unknown as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = realFetch;
});

async function send(from: Actor, activity: Record<string, unknown>): Promise<Response> {
  const body = JSON.stringify({ actor: from.id, ...activity });
  const signed = await signRequest(INBOX, body, from.keyId, from.privateKeyPem);
  return app().request(
    new Request(INBOX, { method: 'POST', headers: signed.headers, body: signed.body }),
    undefined,
    env
  );
}

/** A post we imported from `author`, with its dedupe markers, as ingest leaves it. */
async function imported(author: Actor, n: number, text = '今天的滷味很軟爛，很好'): Promise<StoredPost> {
  const host = new URL(author.id).host;
  const handle = `@${author.username}@${host}`;
  const createdAt = NOW - n * 60_000;
  const post: StoredPost = {
    id: createPostId(createdAt),
    authorId: remoteAuthorId(handle),
    text,
    originalText: text,
    category: 'food_treaty',
    heat: analyzeHeat(text),
    softenedBy: 'none',
    createdAt,
    topics: [],
    images: [],
    remote: {
      objectId: `${author.id}/statuses/${n}`,
      handle,
      host,
      url: `https://${host}/@${author.username}/${n}`,
    },
  };
  await putPost(store, post);
  await markIngested(store.bucket, post.remote!.objectId, post.id, post.remote!.url);
  return post;
}

function noteObject(post: StoredPost, author: Actor, overrides: Record<string, unknown> = {}) {
  return {
    id: post.remote!.objectId,
    type: 'Note',
    attributedTo: author.id,
    content: '<p>今天的便當也很軟爛</p>',
    to: ['https://www.w3.org/ns/activitystreams#Public'],
    ...overrides,
  };
}

describe('Delete of a post', () => {
  test('the author can retract it, and both dedupe markers go with it', async () => {
    const author = await makeActor('https://mastodon.social', 'someone');
    actors.push(author);
    const post = await imported(author, 1);

    const response = await send(author, {
      type: 'Delete',
      object: { id: post.remote!.objectId, type: 'Tombstone' },
    });

    expect(response.status).toBe(202);
    expect(await getPost(store, post.id)).toBeNull();
    expect(await findIngested(store.bucket, post.remote!.objectId, post.remote!.url)).toBeNull();
  });

  test('another account on the same server cannot', async () => {
    const author = await makeActor('https://mastodon.social', 'someone');
    const neighbour = await makeActor('https://mastodon.social', 'neighbour');
    actors.push(author, neighbour);
    const post = await imported(author, 1);

    const response = await send(neighbour, { type: 'Delete', object: post.remote!.objectId });

    expect(response.status).toBe(403);
    expect(await getPost(store, post.id)).not.toBeNull();
  });

  test('an account with the same name on another server cannot', async () => {
    const author = await makeActor('https://mastodon.social', 'someone');
    const impostor = await makeActor('https://evil.example', 'someone');
    actors.push(author, impostor);
    const post = await imported(author, 1);

    const response = await send(impostor, { type: 'Delete', object: post.remote!.objectId });

    expect(response.status).toBe(403);
    expect(await getPost(store, post.id)).not.toBeNull();
  });

  test('an unsigned Delete is refused before anything is looked up', async () => {
    const author = await makeActor('https://mastodon.social', 'someone');
    actors.push(author);
    const post = await imported(author, 1);

    const response = await app().request(
      new Request(INBOX, {
        method: 'POST',
        body: JSON.stringify({ type: 'Delete', actor: author.id, object: post.remote!.objectId }),
      }),
      undefined,
      env
    );

    expect(response.status).toBe(401);
    expect(await getPost(store, post.id)).not.toBeNull();
  });
});

describe('Delete of an actor', () => {
  test('removes every post imported from that actor and nobody else’s', async () => {
    const leaving = await makeActor('https://mastodon.social', 'someone');
    const staying = await makeActor('https://mastodon.social', 'neighbour');
    actors.push(leaving, staying);
    const gone = [await imported(leaving, 1), await imported(leaving, 2)];
    const kept = await imported(staying, 3);

    const response = await send(leaving, { type: 'Delete', object: leaving.id });

    expect(response.status).toBe(202);
    for (const post of gone) {
      expect(await getPost(store, post.id)).toBeNull();
      expect(await findIngested(store.bucket, post.remote!.objectId, post.remote!.url)).toBeNull();
    }
    expect(await getPost(store, kept.id)).not.toBeNull();
  });

  test('an actor cannot delete a different actor', async () => {
    const target = await makeActor('https://mastodon.social', 'someone');
    const attacker = await makeActor('https://mastodon.social', 'neighbour');
    actors.push(target, attacker);
    const post = await imported(target, 1);

    await send(attacker, { type: 'Delete', object: target.id });

    expect(await getPost(store, post.id)).not.toBeNull();
  });
});

describe('Update of an imported post', () => {
  test('an edit by the author is re-imported through the same policy', async () => {
    const author = await makeActor('https://mastodon.social', 'someone');
    actors.push(author);
    const post = await imported(author, 1);

    const response = await send(author, { type: 'Update', object: noteObject(post, author) });

    expect(response.status).toBe(202);
    const updated = await getPost(store, post.id);
    expect(updated?.text).toBe('今天的便當也很軟爛');
    expect(updated?.originalText).toBe('今天的便當也很軟爛');
    // Identity is not the update's to change.
    expect(updated?.createdAt).toBe(post.createdAt);
    expect(updated?.remote?.url).toBe(post.remote!.url);
  });

  test('an edit that adds a content warning withdraws the post', async () => {
    const author = await makeActor('https://mastodon.social', 'someone');
    actors.push(author);
    const post = await imported(author, 1);

    await send(author, { type: 'Update', object: noteObject(post, author, { summary: '劇透' }) });

    expect(await getPost(store, post.id)).toBeNull();
  });

  test('an edit into a fight withdraws the post rather than cooling it', async () => {
    const author = await makeActor('https://mastodon.social', 'someone');
    actors.push(author);
    const post = await imported(author, 1);

    await send(author, {
      type: 'Update',
      object: noteObject(post, author, { content: '<p>又是那些覺青在認知作戰，一群垃圾</p>' }),
    });

    expect(await getPost(store, post.id)).toBeNull();
  });

  test('an edit that goes followers-only withdraws the post', async () => {
    const author = await makeActor('https://mastodon.social', 'someone');
    actors.push(author);
    const post = await imported(author, 1);

    await send(author, {
      type: 'Update',
      object: noteObject(post, author, { to: [`${author.id}/followers`] }),
    });

    expect(await getPost(store, post.id)).toBeNull();
  });

  test('somebody else cannot rewrite it', async () => {
    const author = await makeActor('https://mastodon.social', 'someone');
    const neighbour = await makeActor('https://mastodon.social', 'neighbour');
    actors.push(author, neighbour);
    const post = await imported(author, 1);

    const response = await send(neighbour, {
      type: 'Update',
      object: noteObject(post, neighbour),
    });

    expect(response.status).toBe(403);
    expect((await getPost(store, post.id))?.text).toBe(post.text);
  });
});

describe('the outbox the Person document advertises', () => {
  test('serves the account’s own visible posts, and counts only what it can page', async () => {
    const user = await createUser(store, NOW);
    const text = '便當裡的茄子今天很軟爛';
    const own = (n: number): StoredPost => ({
      id: createPostId(NOW - n * 60_000),
      authorId: user.id,
      text,
      originalText: null,
      category: 'soft_daily',
      heat: analyzeHeat(text),
      softenedBy: 'none',
      createdAt: NOW - n * 60_000,
      topics: [],
      remote: null,
    });
    const visible = own(1);
    const hidden = own(2);
    await putPost(store, visible);
    await putPost(store, hidden);
    await hidePost(store, hidden, NOW);

    const base = `https://${DOMAIN}/ap/users/${preferredUsername(user.id)}/outbox`;
    const collection = (await (await app().request(base, undefined, env)).json()) as {
      type: string;
      totalItems: number;
      first: string;
    };
    expect(collection.type).toBe('OrderedCollection');
    expect(collection.totalItems).toBe(1);

    const page = (await (await app().request(collection.first, undefined, env)).json()) as {
      orderedItems: { type: string; object: { id: string } }[];
    };
    expect(page.orderedItems).toHaveLength(1);
    expect(page.orderedItems[0]?.type).toBe('Create');
    expect(page.orderedItems[0]?.object.id).toBe(`https://${DOMAIN}/ap/posts/${visible.id}`);
  });
});

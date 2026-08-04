// Deleting an account, for real.
//
// Apple's App Review guideline 5.1.1(v) requires any app offering account
// creation to offer in-app deletion, but the reason to do it properly is simpler
// than that: an account that is "deleted" while its posts stay up is a lie.
//
// What has to go:
//
//   posts/<id>.json              everything they wrote
//   authors/<userId>/<postId>    the index of it
//   reactions/<postId>/<userId>  their reactions elsewhere, and every reaction
//                                on their posts
//   topics/<topic>/<postId>      their posts' topic links
//   auth/passkeys/<id>           every credential
//   auth/apple/<sub>
//   auth/users/<userId>/creds/*
//   fediverse/followers/<id>/*   who followed them
//   fediverse/keys/<id>.json     their signing key
//   fediverse/usernames/<name>   the actor name, so it cannot be resolved
//   users/<id>.json              the account itself, deleted LAST
//
// The ordering matters: satellites first, account record last. A run that dies
// halfway leaves the account present, so a retry finds it and picks up where it
// stopped. Deleting the account first would strand everything else with no way
// to enumerate it.
//
// Scans are page-bounded. When a bound is hit the run stops *before* removing
// the account record and reports `complete: false`, so the caller retries. It
// never returns success over a partial delete.

import { listCredentials } from '../storage/credentials';
import { deleteBlocksInvolving } from '../storage/moderation';
import { authorPrefix, postIdFromKey, userKey } from '../storage/keys';
import { parseTopicLinkKey } from '../storage/topics';
import { userIdFromReactionKey } from '../storage/keys';
import { preferredUsername } from '../fediverse/config';
import { forgetLinks } from '../storage/links';
import { forgetSubscriptions } from '../storage/sources';

/** 1000 keys per page, so this is 50k objects per prefix per call. */
const MAX_PAGES = 50;

export interface DeletionSummary {
  /** False when a scan hit its page bound; call again to continue. */
  complete: boolean;
  posts: number;
  reactions: number;
  reports: number;
  blocks: number;
  topicLinks: number;
  credentials: number;
  followers: number;
  /** 聯邦訂閱 dropped. A source left with no subscribers is deregistered too. */
  subscriptions: number;
  /** Third-party access tokens deleted. */
  linkedAccounts: number;
}

interface Scan {
  keys: string[];
  truncated: boolean;
}

/** Page through a prefix, keeping the keys a predicate accepts. */
async function scan(
  bucket: R2Bucket,
  prefix: string,
  keep: (key: string, meta: Record<string, string> | undefined) => boolean
): Promise<Scan> {
  const keys: string[] = [];
  let cursor: string | undefined;
  let pages = 0;

  do {
    const listed: R2Objects = await bucket.list({
      prefix,
      limit: 1000,
      cursor,
      include: ['customMetadata'],
    });
    pages += 1;

    for (const object of listed.objects) {
      if (keep(object.key, object.customMetadata)) keys.push(object.key);
    }

    cursor = listed.truncated ? listed.cursor : undefined;
    if (cursor && pages >= MAX_PAGES) return { keys, truncated: true };
  } while (cursor);

  return { keys, truncated: false };
}

/** R2 takes at most 1000 keys per delete call. */
async function deleteAll(bucket: R2Bucket, keys: readonly string[]): Promise<void> {
  for (let i = 0; i < keys.length; i += 1000) {
    await bucket.delete(keys.slice(i, i + 1000));
  }
}

export async function deleteAccount(
  bucket: R2Bucket,
  userId: string
): Promise<DeletionSummary> {
  // Post authorship lives in customMetadata, so finding someone's posts is a
  // list scan with no object reads at all.
  const posts = await scan(bucket, 'posts/', (_key, meta) => meta?.a === userId);
  const postIds = new Set(
    posts.keys.flatMap((key) => {
      const id = postIdFromKey(key);
      return id ? [id] : [];
    })
  );

  // One pass over reactions catches both directions: reactions *on* their posts,
  // and reactions *by* them on everyone else's.
  const reactions = await scan(bucket, 'reactions/', (key) => {
    if (userIdFromReactionKey(key) === userId) return true;
    const postId = key.slice('reactions/'.length).split('/')[0];
    return postId ? postIds.has(postId) : false;
  });

  const topicLinks = await scan(bucket, 'topics/', (key) => {
    const parsed = parseTopicLinkKey(key);
    return parsed ? postIds.has(parsed.postId) : false;
  });

  // Their own prefix, so no predicate. Not counted separately in the summary:
  // there is exactly one link per post, so it would report `posts` twice under
  // a second name.
  const authorLinks = await scan(bucket, authorPrefix(userId), () => true);

  const followers = await scan(bucket, `fediverse/followers/${userId}/`, () => true);

  // Not a bulk key delete: dropping the last subscriber to a source has to
  // deregister it, or the cron keeps requesting somebody else's server every
  // fifteen minutes on behalf of an account that no longer exists.
  const subscriptions = await forgetSubscriptions(bucket, userId);

  // Third-party access tokens. These are the only credentials xrend holds for
  // somebody else's server, and an account that is gone must not leave one
  // behind — there would be nobody left who could revoke it from this side.
  const links = await forgetLinks(bucket, userId);

  // Blocks in both directions, and reports either filed by them or filed on
  // their posts. Leaving a block behind would keep silencing someone on behalf
  // of an account that no longer exists.
  const blocks = await deleteBlocksInvolving(bucket, userId);
  const reports = await scan(bucket, 'reports/', (key) => {
    const rest = key.slice('reports/'.length);
    const slash = rest.indexOf('/');
    if (slash < 0) return false;
    return postIds.has(rest.slice(0, slash)) || rest.slice(slash + 1) === userId;
  });

  const credentials = await listCredentials(bucket, userId);
  const credentialKeys = credentials.flatMap((entry) =>
    entry.method === 'apple'
      ? [
          `auth/apple/${encodeURIComponent(entry.id.replace(/^apple:/, ''))}`,
          `auth/users/${userId}/creds/apple`,
        ]
      : [`auth/passkeys/${entry.id}`, `auth/users/${userId}/creds/${entry.id}`]
  );

  await deleteAll(bucket, reactions.keys);
  await deleteAll(bucket, topicLinks.keys);
  await deleteAll(bucket, reports.keys);
  await deleteAll(bucket, blocks);
  await deleteAll(bucket, authorLinks.keys);
  await deleteAll(bucket, posts.keys);
  await deleteAll(bucket, followers.keys);
  await deleteAll(bucket, credentialKeys);

  const complete =
    !posts.truncated &&
    !authorLinks.truncated &&
    !reactions.truncated &&
    !topicLinks.truncated &&
    !reports.truncated &&
    !subscriptions.truncated &&
    !links.truncated;

  const summary: DeletionSummary = {
    complete,
    posts: posts.keys.length,
    reactions: reactions.keys.length,
    reports: reports.keys.length,
    blocks: blocks.length,
    topicLinks: topicLinks.keys.length,
    credentials: credentials.length,
    followers: followers.keys.length,
    subscriptions: subscriptions.count,
    linkedAccounts: links.count,
  };

  // Only now, and only if nothing was left behind. While `users/<id>.json`
  // exists the account is still findable, which is what makes a retry work.
  if (complete) {
    await deleteAll(bucket, [
      `fediverse/keys/${userId}.json`,
      `fediverse/usernames/${preferredUsername(userId)}.json`,
      userKey(userId),
    ]);
  }

  return summary;
}

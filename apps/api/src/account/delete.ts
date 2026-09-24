// Deleting an account, for real.
//
// Apple's App Review guideline 5.1.1(v) requires any app offering account
// creation to offer in-app deletion, but the reason to do it properly is simpler
// than that: an account that is "deleted" while its posts stay up is a lie.
//
// What has to go:
//
//   D1 posts                     everything they wrote, and its index — one row
//   D1 reactions                 their reactions elsewhere, and every reaction
//                                on their posts
//   D1 blocks                    both directions
//   D1 users                     the account itself, and with it the actor
//                                username, deleted LAST
//   posts/<id>.json              the archived bodies
//   D1 post_topics               their posts' topic links (post cascade)
//   D1 reports                   reports by them and on their posts
//   D1 followers/subscriptions  federation relationships
//   D1 linked_accounts/states    third-party credentials and pending OAuth
//   D1 push_devices              資訊提醒 device tokens, deleted FIRST
//   auth/passkeys/<id>           every credential
//   auth/apple/<sub>
//   auth/users/<userId>/creds/*
//   fediverse/keys/<id>.json     their signing key
//
// The ordering matters: satellites first, account record last. A run that dies
// halfway leaves the account present, so a retry finds it and picks up where it
// stopped. Deleting the account first would strand everything else with no way
// to enumerate it. The posts are on the *late* side of that line for the same
// reason — every other sweep is keyed by post id.
//
// D1 queries are exhaustive. The one remaining R2 index (credentials) paginates
// until EOF; every other R2 cleanup uses an exact key. `complete` stays in the
// wire contract for old clients, but a successful run can no longer truncate.

import { listCredentials } from '../storage/credentials';
import { deleteFollowersFor } from '../storage/fediverse';
import { deleteBlocksInvolving, deleteReportsInvolving } from '../storage/moderation';
import { deleteAuthorPosts, listAllAuthorPostIds } from '../storage/posts';
import { deleteReactionsInvolving } from '../storage/reactions';
import type { Store } from '../storage/store';
import { deleteUser } from '../storage/users';
import { countAuthorTopicLinks } from '../storage/topics';
import { forgetLinks } from '../storage/links';
import { forgetSubscriptions } from '../storage/sources';
import { forgetPushDevices } from '../storage/push';

export interface DeletionSummary {
  /** Kept for older clients; successful D1-backed deletion is always complete. */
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

/** R2 takes at most 1000 keys per delete call. */
async function deleteAll(bucket: R2Bucket, keys: readonly string[]): Promise<void> {
  for (let i = 0; i < keys.length; i += 1000) {
    await bucket.delete(keys.slice(i, i + 1000));
  }
}

export async function deleteAccount(store: Store, userId: string): Promise<DeletionSummary> {
  const bucket = store.bucket;

  // First, before anything slower can fail: a device token is the one thing
  // here that makes xrend *send* something on the account's behalf, and the
  // wake cron must not keep nudging a phone for an account that asked to be
  // gone while the rest of this run is still in progress (spec §15.3).
  await forgetPushDevices(store, userId);

  // Authorship is an indexed column now, so finding somebody's posts is one
  // query rather than a page-bounded scan of every object under `posts/` — and
  // nothing in this half can run out of budget and have to ask to be called
  // again. Discovered here but deleted at the end: the reaction, topic and
  // report sweeps below are all keyed by post id, so removing the posts first
  // would leave a failed run with no way to find what belonged to them.
  const authoredPostIds = await listAllAuthorPostIds(store, userId);
  // One statement catches both directions: reactions *on* their posts, and
  // reactions *by* them on everyone else's. Runs before the posts go, because
  // the second direction is found by joining against them.
  const reactions = await deleteReactionsInvolving(store, userId);

  const topicLinks = await countAuthorTopicLinks(store, userId);

  const followers = await deleteFollowersFor(store, userId);

  // Not a bulk key delete: dropping the last subscriber to a source has to
  // deregister it, or the cron keeps requesting somebody else's server every
  // fifteen minutes on behalf of an account that no longer exists.
  const subscriptions = await forgetSubscriptions(store, userId);

  // Third-party access tokens. These are the only credentials xrend holds for
  // somebody else's server, and an account that is gone must not leave one
  // behind — there would be nobody left who could revoke it from this side.
  const links = await forgetLinks(store, userId);

  // Blocks in both directions, and reports either filed by them or filed on
  // their posts. Leaving a block behind would keep silencing someone on behalf
  // of an account that no longer exists.
  const blocks = await deleteBlocksInvolving(store, userId);
  const reports = await deleteReportsInvolving(store, userId);

  const credentials = await listCredentials(bucket, userId);
  const credentialKeys = credentials.flatMap((entry) =>
    entry.method === 'apple'
      ? [
          `auth/apple/${encodeURIComponent(entry.id.replace(/^apple:/, ''))}`,
          `auth/users/${userId}/creds/apple`,
        ]
      : [`auth/passkeys/${entry.id}`, `auth/users/${userId}/creds/${entry.id}`]
  );

  await deleteAll(bucket, credentialKeys);

  const summary: DeletionSummary = {
    // Kept in the wire contract for clients built before the D1 migration.
    // Every remaining R2 operation uses an exact key or exhausts pagination,
    // so there is no bounded scan left that can make this false.
    complete: true,
    posts: authoredPostIds.length,
    reactions,
    reports,
    blocks,
    topicLinks,
    credentials: credentials.length,
    followers,
    subscriptions,
    linkedAccounts: links,
  };

  // Only now, and only if nothing was left behind. While the account row exists
  // the posts are still enumerable, which is what makes a retry work — so this
  // is also why the posts go here and not earlier.
  await deleteAuthorPosts(store, userId, authoredPostIds);
  await deleteAll(bucket, [`fediverse/keys/${userId}.json`]);
  // Takes the actor username, followers and any in-flight OAuth states through
  // their D1 relations. This row is deliberately last so every earlier failure
  // remains retryable.
  await deleteUser(store, userId);

  return summary;
}

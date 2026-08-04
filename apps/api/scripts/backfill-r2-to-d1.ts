// Run only through a remote Wrangler dev session while the legacy Worker still
// serves production:
//
//   wrangler dev --config .backfill-wrangler.jsonc --remote --port 8791 \
//     --var BACKFILL_TOKEN:<one-time-random-value>
//
// **The separate config is not optional.** `wrangler.jsonc` sets
// `preview_bucket_name`, and `--remote` honours it — so running this against
// the main config binds `xrend-preview`, reads an empty bucket, and reports a
// clean run that migrated nothing. `.backfill-wrangler.jsonc` binds the real
// bucket and has no preview to fall into.
//
// Three passes, in this order:
//
//   1. POST /?what=accounts    users, blocks, followers. One shot.
//   2. POST /                  posts, paged — follow `nextCursor` until null.
//   3. POST /?what=reactions   reactions. One shot.
//
// The order is the foreign keys: `followers.user_id` needs its user, and
// `reactions.post_id` needs its post. Running them out of order does not
// corrupt anything — the rows that cannot land are reported as `orphan` and
// the pass finishes — but it does mean re-running to pick them up.
//
// Accounts are first because that is the pass whose absence locks people out:
// an account with no row cannot be read by `requireSession`, and its passkey
// resolves to a userId that then does not exist.
//
// Remote dev gives this temporary entry point production bindings without
// deploying it as a public route. Every pass is idempotent and none of them
// mutates R2, so the old Worker stays healthy until traffic is switched and any
// pass is safe to re-run from the start.

import {
  backfillLegacyAccounts,
  backfillLegacyPostPage,
  backfillLegacyReactions,
} from '../src/migrations/legacy-r2';
import type { Env } from '../src/env';
import { storeFor } from '../src/storage/store';

interface BackfillEnv extends Env {
  BACKFILL_TOKEN: string;
}

export default {
  async fetch(request: Request, env: BackfillEnv): Promise<Response> {
    if (request.method !== 'POST') return new Response('Not found', { status: 404 });
    if (!env.BACKFILL_TOKEN) return new Response('Backfill token is not configured', { status: 503 });
    if (request.headers.get('authorization') !== `Bearer ${env.BACKFILL_TOKEN}`) {
      return new Response('Unauthorized', { status: 401 });
    }

    const url = new URL(request.url);
    const store = storeFor(env);

    const what = url.searchParams.get('what');
    if (what === 'accounts') return Response.json(await backfillLegacyAccounts(store));
    if (what === 'reactions') return Response.json(await backfillLegacyReactions(store));

    const cursor = url.searchParams.get('cursor') ?? undefined;
    const page = await backfillLegacyPostPage(store, cursor);
    return Response.json(page);
  },
} satisfies ExportedHandler<BackfillEnv>;

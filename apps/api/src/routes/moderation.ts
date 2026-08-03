import {
  AUTO_HIDE_REPORT_THRESHOLD,
  CreateReportInputSchema,
  handleFor,
  type BlockList,
  type ReportResult,
} from '@repo/core';
import { Hono } from 'hono';
import type { AppBindings } from '../env';
import { limitReports } from '../middleware/rate-limit';
import { badRequest, notFound } from '../http';
import { requireActiveAccount, requireSession } from '../session';
import { isPostId } from '../storage/keys';
import {
  blockUser,
  countReporters,
  listBlocks,
  putReport,
  unblockUser,
} from '../storage/moderation';
import { getPost, hidePost } from '../storage/posts';
import { validate } from './validate';

export const moderationRoutes = new Hono<AppBindings>();

moderationRoutes.use('*', requireSession);
// Reporting is the one moderation action worth a burst brake: it is the surface
// somebody would automate to bury a post they dislike. Blocking is per-account
// and self-limiting, so it is left alone.
moderationRoutes.use('/reports', limitReports);

/**
 * `POST /v1/moderation/reports`
 *
 * One row per (post, reporter), so reporting twice is idempotent and three
 * reports always means three different people. That is the only reading under
 * which an automatic threshold is safe — otherwise one determined person could
 * erase anything they disliked.
 *
 * At {@link AUTO_HIDE_REPORT_THRESHOLD} distinct reporters the post is pulled
 * immediately, pending review. App Review 1.2 asks for a *timely* response, and
 * a solo operator cannot honestly promise to read every report within a day;
 * hiding first and deciding later is what makes that promise keepable.
 */
moderationRoutes.post(
  '/reports',
  requireActiveAccount,
  validate('json', CreateReportInputSchema),
  async (c) => {
    const { postId, reason, note } = c.req.valid('json');
    if (!isPostId(postId)) throw badRequest('That is not a post id.');

    const bucket = c.env.XREND_BUCKET;
    const post = await getPost(bucket, postId);
    if (!post) throw notFound('這篇貼文已經飄走了。');

    const now = Date.now();
    await putReport(bucket, {
      postId,
      reporterId: c.var.userId,
      reason,
      note: note ?? null,
      createdAt: now,
    });

    const reporters = await countReporters(bucket, postId);
    const shouldHide = reporters >= AUTO_HIDE_REPORT_THRESHOLD;
    if (shouldHide && !post.hiddenAt) await hidePost(bucket, post, now);

    // `hidden` is the real state, not a reassurance. Telling someone their
    // report "worked" when it was the first of three would be a placebo.
    const body: ReportResult = {
      reported: true,
      hidden: shouldHide || post.hiddenAt !== null,
    };
    return c.json(body, 201);
  }
);

/**
 * `PUT /v1/moderation/blocks/:userId`
 *
 * Blocking is one-directional and private: the blocked account is never told.
 * It takes effect in ranking rather than in the app, so a blocked person's posts
 * do not merely get hidden on one device — they stop being served.
 */
moderationRoutes.put('/blocks/:userId', requireActiveAccount, async (c) => {
  const blockedId = decodeURIComponent(c.req.param('userId'));
  if (!blockedId) throw badRequest('That is not a user id.');
  if (blockedId === c.var.userId) throw badRequest('你沒辦法封鎖你自己。');

  await blockUser(c.env.XREND_BUCKET, c.var.userId, blockedId, Date.now());
  return c.body(null, 204);
});

moderationRoutes.delete('/blocks/:userId', requireActiveAccount, async (c) => {
  await unblockUser(c.env.XREND_BUCKET, c.var.userId, decodeURIComponent(c.req.param('userId')));
  return c.body(null, 204);
});

/**
 * A blocked account's display name.
 *
 * Federated posts carry `remote:@someone@mastodon.social` as their author id, and
 * running that through `handleFor()` would invent a Chinese nickname for a real
 * person on another server. Their actual handle is already in the id.
 */
function displayHandle(userId: string): string {
  return userId.startsWith('remote:') ? userId.slice('remote:'.length) : handleFor(userId);
}

moderationRoutes.get('/blocks', async (c) => {
  const blocks = await listBlocks(c.env.XREND_BUCKET, c.var.userId);
  const body: BlockList = {
    blocked: blocks.map((block) => ({
      userId: block.blockedId,
      handle: displayHandle(block.blockedId),
      blockedAt: block.blockedAt,
    })),
  };
  return c.json(body);
});

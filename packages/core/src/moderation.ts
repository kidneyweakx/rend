// Reporting and blocking.
//
// App Review guideline 1.2 requires user-generated content to have a filter, a
// report mechanism with timely response, a way to block abusive users, and
// published contact details. xrend has the filter (the cooler and the category
// taxonomy); this file is the other two.
//
// The tone here is deliberately different from the rest of the app. Everywhere
// else xrend is unbothered — 「算了啦」, 「沒差」. Reporting is the one place where
// being cute would be a failure: somebody using this is not relaxed, and the
// copy should not pretend they are.
//
// One design note worth stating: a report is one row per (post, reporter). It
// cannot be stacked by one person, so "3 reports" always means three different
// people, which is the only reading under which an automatic threshold is safe.

import * as v from 'valibot';

export const REPORT_REASONS = [
  'harassment',
  'hate',
  'sexual',
  'violence',
  'spam',
  'self_harm',
  'illegal',
  'other',
] as const;

export type ReportReason = (typeof REPORT_REASONS)[number];

export const ReportReasonSchema = v.picklist(REPORT_REASONS);

/**
 * Distinct reporters needed before a post is hidden pending review.
 *
 * The guideline asks for a *timely* response, and a solo operator cannot
 * honestly promise to read every report within a day. Auto-hiding at a low
 * threshold is what makes the promise keepable: the content stops being visible
 * immediately, and a human decides afterwards whether to restore it.
 *
 * Three, not one — a single person must not be able to erase somebody's post by
 * tapping a button, or the report button becomes the heckler's veto.
 */
export const AUTO_HIDE_REPORT_THRESHOLD = 3;

export const REPORT_NOTE_MAX_LENGTH = 300;

export const CreateReportInputSchema = v.object({
  postId: v.string(),
  reason: ReportReasonSchema,
  /** Optional free text. Never shown to anyone but the operator. */
  note: v.optional(
    v.nullable(v.pipe(v.string(), v.trim(), v.maxLength(REPORT_NOTE_MAX_LENGTH))),
    null
  ),
});

export const ReportResultSchema = v.object({
  /** True once this caller's report is on file — idempotent, so re-reporting is fine. */
  reported: v.boolean(),
  /**
   * Whether the post is now hidden. Reported honestly rather than always
   * claiming action: telling someone their report "worked" when it only counted
   * one of three would be a placebo.
   */
  hidden: v.boolean(),
});

export const BlockedUserSchema = v.object({
  userId: v.string(),
  handle: v.string(),
  blockedAt: v.pipe(v.number(), v.integer()),
});

export const BlockListSchema = v.object({
  blocked: v.array(BlockedUserSchema),
});

export type CreateReportInput = v.InferOutput<typeof CreateReportInputSchema>;
export type ReportResult = v.InferOutput<typeof ReportResultSchema>;
export type BlockedUser = v.InferOutput<typeof BlockedUserSchema>;
export type BlockList = v.InferOutput<typeof BlockListSchema>;

// The wake cron step. Client-owned feed spec §15.3, Phase 7.
//
// Two fixed Taipei-time windows a day — 12:00–12:59 and 19:00–19:59. The cron
// fires every 15 minutes, so each window gets four chances, and a device is
// claimed at most once per window (`claimWakes`). Two windows, one claim each:
// at most `PUSH_WAKES_PER_DAY_MAX` wakes per device per day by construction.
//
// Why fixed windows rather than a per-device schedule:
//
//   - the server must not hold a schedule. Quiet hours are the device's, and a
//     per-device wake time is a routine by another name (§15.3, §4.1);
//   - one window wakes everyone in a handful of batched requests, instead of a
//     trickle of tiny ones all day;
//   - lunch and early evening are when a "your cup has new things" alert is
//     least intrusive, both are clear of the device's default 23:00–08:00 quiet
//     hours for Taiwan, and the evening one ends well before 宵夜模式.
//
// A device abroad is woken at Taipei noon and evening all the same. That is
// fine: the wake shows nothing by itself, and the device's own quiet hours
// decide whether its sync turns into a visible alert.
//
// Wakes are best effort in both directions. A window missed — Expo down, the
// OS throttling background work — is not made up with a generic alert; the
// next foreground sync fills the Info Inbox instead (A14).

import { PUSH_WAKES_PER_DAY_MAX } from '@repo/core';
import type { Env } from '../env';
import { storeFor, type Store } from '../storage/store';
import {
  claimWakes,
  countUnclaimedWakes,
  expireReceipts,
  pendingReceipts,
  recordReceipts,
  recordWakeOutcomes,
  type PendingReceipt,
  type WakeOutcome,
} from '../storage/push';
import {
  EXPO_RECEIPTS_BATCH_MAX,
  EXPO_SEND_BATCH_MAX,
  fetchReceipts,
  pushConfig,
  sendWakes,
  wakeMessage,
  type Fetcher,
  type PushConfig,
} from './expo';

/** Taipei-time hours a wake window opens. Each lasts an hour. */
export const WAKE_WINDOW_HOURS = [12, 19] as const;

// Not derived at runtime, so a third window cannot be added without this line
// failing to compile — the daily ceiling is the spec's, not a tunable.
const _ceiling: typeof PUSH_WAKES_PER_DAY_MAX = WAKE_WINDOW_HOURS.length;
void _ceiling;

/** Taipei has no DST, so UTC+8 is exact. */
const TAIPEI_OFFSET_MS = 8 * 60 * 60 * 1000;

/**
 * Batches of `EXPO_SEND_BATCH_MAX` sent per cron run: up to 1000 devices, and
 * four runs per window. Anything left is reported as `deferred`, never silently
 * dropped — and a window that ends with devices still deferred is logged as
 * such, because a fleet that has outgrown this reads the same as a quiet one
 * otherwise.
 */
const SEND_BATCHES_PER_RUN = 10;

/** Receipt lookups per run. */
const RECEIPT_BATCHES_PER_RUN = 3;

/** Expo recommends reading receipts about 15 minutes after sending… */
const RECEIPT_DELAY_MS = 15 * 60 * 1000;
/** …and keeps them for a day. */
const RECEIPT_TTL_MS = 24 * 60 * 60 * 1000;

/**
 * The window `now` falls in, as its sortable key (`'YYYY-MM-DDTHH'`, Taipei
 * time), or `null` outside both windows.
 */
export function wakeSlotAt(now: number): string | null {
  const taipei = new Date(now + TAIPEI_OFFSET_MS);
  const hour = taipei.getUTCHours();
  if (!(WAKE_WINDOW_HOURS as readonly number[]).includes(hour)) return null;
  return `${taipei.toISOString().slice(0, 10)}T${String(hour).padStart(2, '0')}`;
}

export interface WakeSummary {
  /** The window this run served, or null outside the windows. */
  slot: string | null;
  /** Wakes Expo accepted a ticket for. */
  woken: number;
  /** Tokens disabled on DeviceNotRegistered, from tickets or receipts. */
  disabled: number;
  /** Claimed but not delivered to Expo — the window is lost for these. */
  failed: number;
  /** Eligible devices not yet claimed for this window when the run ended. */
  deferred: number;
  /** Receipts read this run. */
  receipts: number;
}

async function readReceipts(
  store: Store,
  config: PushConfig,
  fetcher: Fetcher,
  now: number,
  summary: WakeSummary
): Promise<void> {
  await expireReceipts(store, now - RECEIPT_TTL_MS);
  for (let batch = 0; batch < RECEIPT_BATCHES_PER_RUN; batch += 1) {
    const pending = await pendingReceipts(store, now - RECEIPT_DELAY_MS, EXPO_RECEIPTS_BATCH_MAX);
    if (pending.length === 0) return;
    const results = await fetchReceipts(config, pending.map((entry) => entry.receiptId), fetcher);
    if (!results) return;

    const resolved: PendingReceipt[] = [];
    const unregistered: PendingReceipt[] = [];
    for (const entry of pending) {
      const result = results.get(entry.receiptId);
      if (!result) continue; // not ready yet; `expireReceipts` ends the wait
      if (result.kind === 'unregistered') unregistered.push(entry);
      else resolved.push(entry);
    }
    await recordReceipts(store, { resolved, unregistered, now });
    summary.receipts += resolved.length + unregistered.length;
    summary.disabled += unregistered.length;
    // Nothing resolved means the rest is not ready either; asking again now
    // would only repeat the same question.
    if (resolved.length + unregistered.length === 0 || pending.length < EXPO_RECEIPTS_BATCH_MAX) return;
  }
}

async function sendWindow(
  store: Store,
  config: PushConfig,
  fetcher: Fetcher,
  slot: string,
  now: number,
  summary: WakeSummary
): Promise<void> {
  for (let batch = 0; batch < SEND_BATCHES_PER_RUN; batch += 1) {
    const claimed = await claimWakes(store, slot, now, EXPO_SEND_BATCH_MAX);
    if (claimed.length === 0) return;

    const tickets = await sendWakes(
      config,
      claimed.map((device) => wakeMessage(device.token, device.generation)),
      fetcher
    );
    if (!tickets) {
      summary.failed += claimed.length;
      continue;
    }

    const outcomes: WakeOutcome[] = claimed.map((device, index) => {
      const ticket = tickets[index]!;
      switch (ticket.kind) {
        case 'ok':
          return { token: device.token, kind: 'ticket', receiptId: ticket.receiptId };
        case 'unregistered':
          return { token: device.token, kind: 'unregistered' };
        case 'error':
          return { token: device.token, kind: 'done' };
      }
    });
    await recordWakeOutcomes(store, outcomes, now);
    for (const ticket of tickets) {
      if (ticket.kind === 'ok') summary.woken += 1;
      else if (ticket.kind === 'unregistered') summary.disabled += 1;
      else summary.failed += 1;
    }
    if (claimed.length < EXPO_SEND_BATCH_MAX) return;
  }
  summary.deferred = await countUnclaimedWakes(store, slot);
}

/**
 * One cron step. `null` when push is not configured — and then it touches
 * neither D1 nor the network.
 */
export async function runWakes(env: Env, fetcher: Fetcher, now: number): Promise<WakeSummary | null> {
  const config = pushConfig(env);
  if (!config) return null;

  const store = storeFor(env);
  const slot = wakeSlotAt(now);
  const summary: WakeSummary = { slot, woken: 0, disabled: 0, failed: 0, deferred: 0, receipts: 0 };

  // Receipts first, so a token Expo has since declared dead is disabled before
  // this window tries it again.
  await readReceipts(store, config, fetcher, now, summary);
  if (slot) await sendWindow(store, config, fetcher, slot, now, summary);
  return summary;
}

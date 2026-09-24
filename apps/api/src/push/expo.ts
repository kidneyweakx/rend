// The Expo push service — the only outbound half of 資訊提醒. Client-owned feed
// spec §15.3.
//
// Everything sent through here is a *wake*, never a notification: data-only,
// `_contentAvailable` so iOS hands it to the background task, no title, no body,
// no sound. The payload is `{ kind: 'wake', generation }` and that is the whole
// of it — no cup, no topping, no keyword, no post. What the person eventually
// sees (if anything) is a local notification the device composes itself after
// its own bounded sync, under quiet hours the server never learns.
//
// Gated on `PUSH_WAKE_ENABLED=true`. Anything else ⇒ `/v1/push` 404s and the
// cron step does nothing, same all-or-nothing rule as federation, passkeys and
// subscriptions.

import type { PushWakeData } from '@repo/core';
import * as v from 'valibot';
import type { Env } from '../env';

export const EXPO_PUSH_SEND_URL = 'https://exp.host/--/api/v2/push/send';
export const EXPO_PUSH_RECEIPTS_URL = 'https://exp.host/--/api/v2/push/getReceipts';

/** Expo's documented ceiling per send request. */
export const EXPO_SEND_BATCH_MAX = 100;
/** Expo's documented ceiling per receipts request. */
export const EXPO_RECEIPTS_BATCH_MAX = 1000;

const TIMEOUT_MS = 5000;

export type Fetcher = (input: string, init?: RequestInit) => Promise<Response>;

export interface PushConfig {
  /** Present when the Expo project has enhanced push security turned on. */
  accessToken: string | null;
}

export function pushConfig(env: Env): PushConfig | null {
  if (env.PUSH_WAKE_ENABLED?.trim() !== 'true') return null;
  return { accessToken: env.EXPO_PUSH_ACCESS_TOKEN?.trim() || null };
}

/**
 * One wake, exactly as it goes on the wire.
 *
 * Kept to the four keys below on purpose, and `push-wake.test.ts` pins the
 * exact shape. `priority: 'normal'` because APNs requires priority 5 for a
 * content-available push (Expo maps `normal` to it) and a wake is never urgent.
 */
export interface WakeMessage {
  to: string;
  data: PushWakeData;
  _contentAvailable: true;
  priority: 'normal';
}

export function wakeMessage(token: string, generation: string): WakeMessage {
  return {
    to: token,
    data: { kind: 'wake', generation },
    _contentAvailable: true,
    priority: 'normal',
  };
}

function headers(config: PushConfig): Record<string, string> {
  return {
    accept: 'application/json',
    'content-type': 'application/json',
    ...(config.accessToken ? { authorization: `Bearer ${config.accessToken}` } : {}),
  };
}

const ErrorDetailsSchema = v.optional(v.object({ error: v.optional(v.string()) }));

const TicketSchema = v.variant('status', [
  v.object({ status: v.literal('ok'), id: v.string() }),
  v.object({ status: v.literal('error'), message: v.optional(v.string()), details: ErrorDetailsSchema }),
]);

const SendResponseSchema = v.object({ data: v.array(TicketSchema) });

const ReceiptSchema = v.variant('status', [
  v.object({ status: v.literal('ok') }),
  v.object({ status: v.literal('error'), message: v.optional(v.string()), details: ErrorDetailsSchema }),
]);

const ReceiptsResponseSchema = v.object({ data: v.record(v.string(), ReceiptSchema) });

/** Per message, in the order sent. */
export type TicketResult =
  | { kind: 'ok'; receiptId: string }
  | { kind: 'unregistered' }
  | { kind: 'error'; code: string };

/**
 * Send up to `EXPO_SEND_BATCH_MAX` wakes in one request. `null` ⇒ the request
 * as a whole failed (network, non-2xx, unreadable body) and nothing is known
 * about any individual message.
 */
export async function sendWakes(
  config: PushConfig,
  messages: readonly WakeMessage[],
  fetcher: Fetcher
): Promise<TicketResult[] | null> {
  if (messages.length === 0) return [];
  if (messages.length > EXPO_SEND_BATCH_MAX) throw new Error('too many messages for one Expo request');
  try {
    const response = await fetcher(EXPO_PUSH_SEND_URL, {
      method: 'POST',
      headers: headers(config),
      body: JSON.stringify(messages),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) return null;
    const parsed = v.safeParse(SendResponseSchema, await response.json());
    // A ticket list that does not line up with what was sent cannot be mapped
    // back to tokens — treat it like any other unreadable answer.
    if (!parsed.success || parsed.output.data.length !== messages.length) return null;
    return parsed.output.data.map((ticket): TicketResult => {
      if (ticket.status === 'ok') return { kind: 'ok', receiptId: ticket.id };
      const code = ticket.details?.error ?? 'unknown';
      return code === 'DeviceNotRegistered' ? { kind: 'unregistered' } : { kind: 'error', code };
    });
  } catch {
    return null;
  }
}

export type ReceiptResult = { kind: 'ok' } | { kind: 'unregistered' } | { kind: 'error'; code: string };

/**
 * Look up receipts. An id missing from the answer is not ready yet. `null` ⇒
 * the request as a whole failed; everything stays pending for the next run.
 */
export async function fetchReceipts(
  config: PushConfig,
  ids: readonly string[],
  fetcher: Fetcher
): Promise<Map<string, ReceiptResult> | null> {
  if (ids.length === 0) return new Map();
  if (ids.length > EXPO_RECEIPTS_BATCH_MAX) throw new Error('too many ids for one Expo request');
  try {
    const response = await fetcher(EXPO_PUSH_RECEIPTS_URL, {
      method: 'POST',
      headers: headers(config),
      body: JSON.stringify({ ids }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) return null;
    const parsed = v.safeParse(ReceiptsResponseSchema, await response.json());
    if (!parsed.success) return null;
    const out = new Map<string, ReceiptResult>();
    for (const [id, receipt] of Object.entries(parsed.output.data)) {
      if (receipt.status === 'ok') out.set(id, { kind: 'ok' });
      else {
        const code = receipt.details?.error ?? 'unknown';
        out.set(id, code === 'DeviceNotRegistered' ? { kind: 'unregistered' } : { kind: 'error', code });
      }
    }
    return out;
  } catch {
    return null;
  }
}

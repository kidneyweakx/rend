// Synchronous, profile-keyed persistence for user-declared cup state.
//
// This module deliberately does not import `libs/storage`: that module creates
// the native MMKV instances, while these functions accept the small structural
// surface they need so Bun tests can use an in-memory store.

import {
  AvoidRuleSchema,
  createDefaultCup,
  CupsStateSchema,
  InfoSubscriptionSchema,
  type AvoidRule,
  type Cup,
  type CupsState,
  type InfoSubscription,
} from "@repo/core";
import * as v from "valibot";

/** The smallest synchronous key/value surface required by these primitives. */
export interface SyncKeyValueStore {
  getString(key: string): string | null | undefined;
  set(key: string, value: string): void;
  remove(key: string): unknown;
}

export const DEFAULT_CUP_NAME = "日常杯";

export const CUPS_STATE_KEY_PREFIX = "cups.state.v1.";
export const AVOID_RULES_KEY_PREFIX = "avoid-rules.v1.";
export const INFO_SUBSCRIPTIONS_KEY_PREFIX = "info-subscriptions.v1.";

export function cupsStateKey(profileKey: string): string {
  return `${CUPS_STATE_KEY_PREFIX}${profileKey}`;
}

export function avoidRulesKey(profileKey: string): string {
  return `${AVOID_RULES_KEY_PREFIX}${profileKey}`;
}

export function infoSubscriptionsKey(profileKey: string): string {
  return `${INFO_SUBSCRIPTIONS_KEY_PREFIX}${profileKey}`;
}

export interface DefaultCupOptions {
  defaultCupName?: string;
  newCupId?: () => string;
  now?: () => number;
}

const AvoidRulesSchema = v.array(AvoidRuleSchema);
const InfoSubscriptionsSchema = v.array(InfoSubscriptionSchema);

/** Build the default through the shared core constructor and schema. */
export function createDefaultCupsState({
  id,
  name,
  now,
}: {
  id: string;
  name: string;
  now: number;
}): CupsState {
  const cup = createDefaultCup({ id, name, now });
  const checked = v.safeParse(CupsStateSchema, {
    cups: [cup],
    activeCupId: cup.id,
  });
  if (!checked.success) throw new TypeError("Invalid default cup state");
  return checked.output;
}

export function readCupsSync(
  store: SyncKeyValueStore,
  profileKey: string,
  options: DefaultCupOptions = {},
): CupsState {
  const key = cupsStateKey(profileKey);
  const raw = store.getString(key);
  if (raw !== null && raw !== undefined) {
    const parsed = parseJson(CupsStateSchema, raw);
    if (parsed !== null) return parsed;
    store.remove(key);
  }

  const state = createDefaultCupsState({
    id: options.newCupId?.() ?? randomCupId(),
    name: options.defaultCupName ?? DEFAULT_CUP_NAME,
    now: options.now?.() ?? Date.now(),
  });
  writeCupsSync(store, profileKey, state);
  return state;
}

export function writeCupsSync(
  store: SyncKeyValueStore,
  profileKey: string,
  state: CupsState,
): void {
  store.set(
    cupsStateKey(profileKey),
    stringifyValidated(CupsStateSchema, state),
  );
}

export function clearCupsSync(
  store: SyncKeyValueStore,
  profileKey: string,
): void {
  store.remove(cupsStateKey(profileKey));
}

export function readAvoidRulesSync(
  store: SyncKeyValueStore,
  profileKey: string,
): AvoidRule[] {
  return readCollection(store, avoidRulesKey(profileKey), AvoidRulesSchema);
}

export function writeAvoidRulesSync(
  store: SyncKeyValueStore,
  profileKey: string,
  rules: readonly AvoidRule[],
): void {
  store.set(
    avoidRulesKey(profileKey),
    stringifyValidated(AvoidRulesSchema, rules),
  );
}

export function clearAvoidRulesSync(
  store: SyncKeyValueStore,
  profileKey: string,
): void {
  store.remove(avoidRulesKey(profileKey));
}

export function readInfoSubscriptionsSync(
  store: SyncKeyValueStore,
  profileKey: string,
): InfoSubscription[] {
  return readCollection(
    store,
    infoSubscriptionsKey(profileKey),
    InfoSubscriptionsSchema,
  );
}

export function writeInfoSubscriptionsSync(
  store: SyncKeyValueStore,
  profileKey: string,
  subscriptions: readonly InfoSubscription[],
): void {
  store.set(
    infoSubscriptionsKey(profileKey),
    stringifyValidated(InfoSubscriptionsSchema, subscriptions),
  );
}

export function clearInfoSubscriptionsSync(
  store: SyncKeyValueStore,
  profileKey: string,
): void {
  store.remove(infoSubscriptionsKey(profileKey));
}

/** Short aliases for callers that use the domain noun rather than the schema name. */
export const readCups = readCupsSync;
export const writeCups = writeCupsSync;
export const clearCups = clearCupsSync;
export const readAvoids = readAvoidRulesSync;
export const writeAvoids = writeAvoidRulesSync;
export const clearAvoids = clearAvoidRulesSync;
export const clearAvoidRules = clearAvoidRulesSync;

function readCollection<TSchema extends v.GenericSchema>(
  store: SyncKeyValueStore,
  key: string,
  schema: TSchema,
): v.InferOutput<TSchema> {
  const raw = store.getString(key);
  if (raw === null || raw === undefined) return [] as v.InferOutput<TSchema>;

  const parsed = parseJson(schema, raw);
  if (parsed !== null) return parsed;

  store.remove(key);
  return [] as v.InferOutput<TSchema>;
}

function parseJson<TSchema extends v.GenericSchema>(
  schema: TSchema,
  raw: string,
): v.InferOutput<TSchema> | null {
  try {
    const parsed = v.safeParse(schema, JSON.parse(raw));
    return parsed.success ? parsed.output : null;
  } catch {
    return null;
  }
}

function stringifyValidated<TSchema extends v.GenericSchema>(
  schema: TSchema,
  value: unknown,
): string {
  const parsed = v.safeParse(schema, value);
  if (!parsed.success) throw new TypeError("Cannot persist invalid cup state");
  return JSON.stringify(parsed.output);
}

function randomCupId(): string {
  const source = (globalThis as { crypto?: { randomUUID?: () => string } })
    .crypto;
  const uuid = source?.randomUUID?.();
  if (uuid) return `cup_${uuid.replace(/-/g, "")}`;
  return `cup_${Date.now().toString(36)}_${Math.random().toString(36).slice(2)}`;
}

export type { AvoidRule, Cup, CupsState, InfoSubscription };

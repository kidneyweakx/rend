// The only supported namespace move: guest -> account.
//
// Planning is intentionally separate from execution. The caller can show the
// concrete cup names in a confirmation surface, and merely asking for that
// preview never writes or deletes anything.
//
// Cups and avoids are MMKV and move here, synchronously. Info subscriptions
// are SQLite (§13.1) and move in `mergeGuestInfoSubscriptions()` right after,
// keyed by the same cup and topping ids the cups just carried across.

import {
  AvoidRuleSchema,
  CupsStateSchema,
  type AvoidRule,
  type CupsState,
} from "@repo/core";
import * as v from "valibot";
import { moveInfoSubscriptions } from "../algorithm/info-subscriptions";
import {
  ACCOUNT_PROFILE_PREFIX,
  isGuestProfileKey,
} from "../algorithm/profile";
import type { AlgorithmDatabase } from "../algorithm/types";
import {
  avoidRulesKey,
  clearAvoidRulesSync,
  clearCupsSync,
  createDefaultCupsState,
  cupsStateKey,
  DEFAULT_CUP_NAME,
  writeAvoidRulesSync,
  writeCupsSync,
} from "./store";
import type { DefaultCupOptions, SyncKeyValueStore } from "./store";
import {
  clearDeviceSourcesSync,
  deviceSourcesKey,
  readDeviceSourcesSync,
  writeDeviceSourcesSync,
  type DeviceSource,
} from "../fediverse/device-sources";
import { formatSource } from "@repo/core";

const AvoidRulesSchema = v.array(AvoidRuleSchema);

type MergeSourceField = "cups" | "avoidRules";

interface MergeProfileKeys {
  cups: string;
  avoidRules: string;
  /**
   * The fediverse sources this phone reads (`libs/fediverse`). User-declared,
   * like cups: a guest who followed people before signing up keeps following
   * them. Only the list moves — its run state and imports are the reservoir's,
   * which §6.1.1 never moves.
   */
  deviceSources: string;
}

interface SourceSnapshot {
  cups: string | null;
  avoidRules: string | null;
  deviceSources: string | null;
}

interface ReadyGuestMergePlan {
  kind: "ready";
  sourceProfileKey: string;
  targetProfileKey: string;
  cups: CupsState;
  avoids: AvoidRule[];
  deviceSources: DeviceSource[];
  cupNames: string[];
  /** `#貓 · klog.tw`, `@hi176@matters.town` — named in the prompt, like the cups. */
  sourceLabels: string[];
  /** Internal confirmation guard; the UI only needs the fields above. */
  sourceSnapshot: SourceSnapshot;
}

export type GuestMergePlan =
  | ReadyGuestMergePlan
  | {
      kind: "source_missing";
      sourceProfileKey: string;
      targetProfileKey: string;
    }
  | {
      kind: "target_not_empty";
      sourceProfileKey: string;
      targetProfileKey: string;
      occupiedKeys: string[];
    }
  | {
      kind: "invalid_direction";
      sourceProfileKey: string;
      targetProfileKey: string;
      reason: "source_not_guest" | "target_not_account" | "same_profile";
    }
  | {
      kind: "source_invalid";
      sourceProfileKey: string;
      targetProfileKey: string;
      field: MergeSourceField;
    };

export type GuestMergeResult =
  | {
      kind: "merged";
      sourceProfileKey: string;
      targetProfileKey: string;
      moved: {
        cupCount: number;
        avoidRuleCount: number;
        deviceSourceCount: number;
      };
    }
  | {
      kind: "refused";
      sourceProfileKey: string;
      targetProfileKey: string;
      reason:
        | "plan_not_ready"
        | "source_changed"
        | "source_missing"
        | "target_not_empty";
    };

export function planGuestMerge(
  store: SyncKeyValueStore,
  sourceProfileKey: string,
  targetProfileKey: string,
  options: DefaultCupOptions = {},
): GuestMergePlan {
  if (sourceProfileKey === targetProfileKey) {
    return {
      kind: "invalid_direction",
      sourceProfileKey,
      targetProfileKey,
      reason: "same_profile",
    };
  }
  if (!isGuestProfileKey(sourceProfileKey)) {
    return {
      kind: "invalid_direction",
      sourceProfileKey,
      targetProfileKey,
      reason: "source_not_guest",
    };
  }
  if (!targetProfileKey.startsWith(ACCOUNT_PROFILE_PREFIX)) {
    return {
      kind: "invalid_direction",
      sourceProfileKey,
      targetProfileKey,
      reason: "target_not_account",
    };
  }

  const keys = profileKeys(sourceProfileKey);
  const sourceSnapshot = readSnapshot(store, keys);
  if (!Object.values(sourceSnapshot).some((value) => value !== null)) {
    return { kind: "source_missing", sourceProfileKey, targetProfileKey };
  }

  const targetKeys = profileKeys(targetProfileKey);
  const occupiedKeys = Object.values(targetKeys).filter(
    (key) => readRaw(store, key) !== null,
  );
  if (occupiedKeys.length > 0) {
    return {
      kind: "target_not_empty",
      sourceProfileKey,
      targetProfileKey,
      occupiedKeys,
    };
  }

  const cups =
    sourceSnapshot.cups !== null
      ? parseJson(CupsStateSchema, sourceSnapshot.cups)
      : createDefaultCupsState({
          id: options.newCupId?.() ?? randomMergeCupId(),
          name: options.defaultCupName ?? DEFAULT_CUP_NAME,
          now: options.now?.() ?? Date.now(),
        });
  if (cups === null) {
    return {
      kind: "source_invalid",
      sourceProfileKey,
      targetProfileKey,
      field: "cups",
    };
  }

  const avoids =
    sourceSnapshot.avoidRules !== null
      ? parseJson(AvoidRulesSchema, sourceSnapshot.avoidRules)
      : [];
  if (avoids === null) {
    return {
      kind: "source_invalid",
      sourceProfileKey,
      targetProfileKey,
      field: "avoidRules",
    };
  }

  // Read through the validating reader: a malformed list reads as empty
  // rather than blocking the whole merge on the least important part of it.
  const deviceSources = readDeviceSourcesSync(store, sourceProfileKey);

  return {
    kind: "ready",
    sourceProfileKey,
    targetProfileKey,
    cups,
    avoids,
    deviceSources,
    sourceLabels: deviceSources.map((entry) => formatSource(entry.source)),
    cupNames: [...cups.cups]
      .sort((a, b) => a.order - b.order)
      .map((cup) => cup.name),
    sourceSnapshot,
  };
}

/** Execute only a previously displayed, ready plan. */
export function executeGuestMerge(
  store: SyncKeyValueStore,
  plan: GuestMergePlan,
): GuestMergeResult {
  if (plan.kind !== "ready") {
    return {
      kind: "refused",
      sourceProfileKey: plan.sourceProfileKey,
      targetProfileKey: plan.targetProfileKey,
      reason: "plan_not_ready",
    };
  }

  const sourceKeys = profileKeys(plan.sourceProfileKey);
  const targetKeys = profileKeys(plan.targetProfileKey);
  const currentSnapshot = readSnapshot(store, sourceKeys);
  if (!sameSnapshot(currentSnapshot, plan.sourceSnapshot)) {
    return {
      kind: "refused",
      sourceProfileKey: plan.sourceProfileKey,
      targetProfileKey: plan.targetProfileKey,
      reason: Object.values(currentSnapshot).every((value) => value === null)
        ? "source_missing"
        : "source_changed",
    };
  }

  if (Object.values(targetKeys).some((key) => readRaw(store, key) !== null)) {
    return {
      kind: "refused",
      sourceProfileKey: plan.sourceProfileKey,
      targetProfileKey: plan.targetProfileKey,
      reason: "target_not_empty",
    };
  }

  // Only these three records move. In particular, no viewport key or SQLite
  // profile state is enumerated, copied, or deleted here — info subscriptions
  // follow in `mergeGuestInfoSubscriptions()`, and nothing else moves at all.
  writeCupsSync(store, plan.targetProfileKey, plan.cups);
  if (plan.sourceSnapshot.avoidRules !== null) {
    writeAvoidRulesSync(store, plan.targetProfileKey, plan.avoids);
  }

  if (plan.deviceSources.length > 0) {
    writeDeviceSourcesSync(store, plan.targetProfileKey, plan.deviceSources);
  }

  clearCupsSync(store, plan.sourceProfileKey);
  clearAvoidRulesSync(store, plan.sourceProfileKey);
  clearDeviceSourcesSync(store, plan.sourceProfileKey);

  return {
    kind: "merged",
    sourceProfileKey: plan.sourceProfileKey,
    targetProfileKey: plan.targetProfileKey,
    moved: {
      cupCount: plan.cups.cups.length,
      avoidRuleCount: plan.avoids.length,
      deviceSourceCount: plan.deviceSources.length,
    },
  };
}

/**
 * The SQLite half of a merge: carry the guest's info subscriptions across.
 *
 * Only after a `merged` result — the cups they point at have to have moved
 * first, and a refused merge moves nothing. Same one-way, target-must-be-empty
 * rule as the cups; see `moveInfoSubscriptions()`.
 *
 * If this fails the guest rows stay behind, pointing at cups the guest no
 * longer has: the bells are off in the account, never on in the wrong one.
 */
export async function mergeGuestInfoSubscriptions(
  db: AlgorithmDatabase,
  result: GuestMergeResult,
): Promise<number> {
  if (result.kind !== "merged") return 0;
  const moved = await moveInfoSubscriptions(
    db,
    result.sourceProfileKey,
    result.targetProfileKey,
  );
  return moved.kind === "moved" ? moved.count : 0;
}

export const previewGuestMerge = planGuestMerge;

function profileKeys(profileKey: string): MergeProfileKeys {
  return {
    cups: cupsStateKey(profileKey),
    avoidRules: avoidRulesKey(profileKey),
    deviceSources: deviceSourcesKey(profileKey),
  };
}

function readSnapshot(
  store: SyncKeyValueStore,
  keys: MergeProfileKeys,
): SourceSnapshot {
  return {
    cups: readRaw(store, keys.cups),
    avoidRules: readRaw(store, keys.avoidRules),
    deviceSources: readRaw(store, keys.deviceSources),
  };
}

function readRaw(store: SyncKeyValueStore, key: string): string | null {
  return store.getString(key) ?? null;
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

function sameSnapshot(a: SourceSnapshot, b: SourceSnapshot): boolean {
  return (
    a.cups === b.cups &&
    a.avoidRules === b.avoidRules &&
    a.deviceSources === b.deviceSources
  );
}

function randomMergeCupId(): string {
  const source = (globalThis as { crypto?: { randomUUID?: () => string } })
    .crypto;
  const uuid = source?.randomUUID?.();
  if (uuid) return `cup_${uuid.replace(/-/g, "")}`;
  return `cup_${Date.now().toString(36)}_${Math.random().toString(36).slice(2)}`;
}

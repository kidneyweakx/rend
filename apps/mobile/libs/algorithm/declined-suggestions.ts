// The 「多一點」 cooldown (§7.4, §13.2): options somebody explicitly turned down
// sink to the back of the list for 30 days.
//
// Only a hash is stored. The point is to stop re-offering 「#政治」 to someone
// who said no to it, not to keep a readable list of what they said no to — a
// table of refusals is exactly the kind of preference log §4.1 says never leaves
// the device, and it is better still if it cannot be read on the device either.
//
// "Explicitly" matters. §7.4 also says closing the sheet without choosing leaves
// no state, so only the sheet's 「都不要」 writes here; dismissing it does not.

import { normalizeTarget, type ToppingKind } from "@repo/core";
import { sha256Hex } from "../ml/sha256";
import { DECLINED_SUGGESTION_MAX_AGE_MS } from "./retention";
import type { AlgorithmDatabase } from "./types";

/** The same identity the cup schema de-duplicates toppings by. */
export function suggestionTargetKey(kind: ToppingKind, target: string): string {
  const normalized =
    kind === "semantic"
      ? normalizeTarget(target)
      : kind === "person"
        ? target.trim().normalize("NFKC")
        : target.trim();
  return `${kind}:${normalized}`;
}

export function suggestionTargetHash(kind: ToppingKind, target: string): string {
  return sha256Hex(utf8(suggestionTargetKey(kind, target)));
}

export async function recordDeclinedSuggestions(
  db: AlgorithmDatabase,
  profileKey: string,
  targets: readonly { kind: ToppingKind; target: string }[],
  now: number,
): Promise<void> {
  for (const { kind, target } of targets) {
    await db.runAsync(
      `INSERT INTO declined_suggestions (profile_key, target_hash, declined_at)
       VALUES (?, ?, ?)
       ON CONFLICT (profile_key, target_hash) DO UPDATE SET
         declined_at = excluded.declined_at`,
      [profileKey, suggestionTargetHash(kind, target), now],
    );
  }
}

/**
 * Hashes still inside the cooldown.
 *
 * Filtered by age here as well as swept by `retention.ts`, so an unswept row
 * past 30 days does not keep pushing an option down.
 */
export async function readDeclinedSuggestionHashes(
  db: AlgorithmDatabase,
  profileKey: string,
  now: number,
): Promise<Set<string>> {
  const rows = await db.getAllAsync<{ target_hash: string }>(
    `SELECT target_hash FROM declined_suggestions
     WHERE profile_key = ? AND declined_at >= ?`,
    [profileKey, now - DECLINED_SUGGESTION_MAX_AGE_MS],
  );
  return new Set(rows.map((row) => row.target_hash));
}

/**
 * UTF-8 without `TextEncoder`, which Hermes has only had for a few releases.
 * The hash has to be identical on every runtime that ever wrote one.
 */
function utf8(value: string): Uint8Array {
  const bytes: number[] = [];
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    if (code < 0x80) {
      bytes.push(code);
    } else if (code < 0x800) {
      bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    } else if (code < 0x10000) {
      bytes.push(
        0xe0 | (code >> 12),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f),
      );
    } else {
      bytes.push(
        0xf0 | (code >> 18),
        0x80 | ((code >> 12) & 0x3f),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f),
      );
    }
  }
  return new Uint8Array(bytes);
}

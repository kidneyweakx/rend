// Display names for author ids, from posts this device already holds.
//
// An avoid rule stores the canonical author id (§7.3), never a display label,
// so the avoid list would otherwise show `u_8d9b…`. This looks the handle up in
// the reservoir and the inbox snapshots — a copy the device already has, read
// locally — and says nothing when there is none. It never asks the server who
// someone is; that would tell it whom this person is avoiding.

import type { AlgorithmDatabase } from "./types";

export async function readKnownAuthorHandles(
  db: AlgorithmDatabase,
  profileKey: string,
  authorIds: readonly string[],
): Promise<Map<string, string>> {
  const handles = new Map<string, string>();
  for (const authorId of authorIds) {
    const row =
      (await db.getFirstAsync<{ body: string }>(
        `SELECT body FROM candidates WHERE profile_key = ? AND author_id = ?
         ORDER BY received_at DESC LIMIT 1`,
        [profileKey, authorId],
      )) ??
      (await db.getFirstAsync<{ body: string }>(
        `SELECT body FROM inbox_items
         WHERE profile_key = ? AND author_id = ? AND body IS NOT NULL
         ORDER BY created_at DESC LIMIT 1`,
        [profileKey, authorId],
      ));
    const handle = row ? handleOf(row.body) : null;
    if (handle) handles.set(authorId, handle);
  }
  return handles;
}

function handleOf(body: string): string | null {
  try {
    const parsed = JSON.parse(body) as { author?: { handle?: unknown } };
    return typeof parsed.author?.handle === "string" ? parsed.author.handle : null;
  } catch {
    return null;
  }
}

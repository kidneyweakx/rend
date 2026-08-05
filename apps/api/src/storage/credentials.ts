// Credential and challenge storage.
//
//   auth/challenges/<challenge>          one-time, short-lived, deleted on use
//   auth/passkeys/<credentialId>         the credential itself
//   auth/users/<userId>/creds/<credId>   per-user index, for listing and revoking
//   auth/apple/<sub>                     Apple's opaque per-app subject → userId
//
// Apple's `sub` is stored as the key, not the value, so a login is one lookup
// and we never keep an email — Hide My Email users and everyone else look
// identical to us.

import type { AuthMethod } from '@repo/core';

export interface StoredChallenge {
  challenge: string;
  purpose: 'register' | 'login';
  /** Set for registration: the account this ceremony will create or extend. */
  userId: string | null;
  expiresAt: number;
}

export interface StoredPasskey {
  credentialId: string;
  userId: string;
  /** base64url SPKI/COSE bytes, as @simplewebauthn returns them. */
  publicKey: string;
  counter: number;
  transports: string[];
  label: string | null;
  createdAt: number;
}

export interface CredentialIndexEntry {
  id: string;
  method: AuthMethod;
  label: string | null;
  createdAt: number;
}

const CHALLENGE_PREFIX = 'auth/challenges/';
const PASSKEY_PREFIX = 'auth/passkeys/';
const APPLE_PREFIX = 'auth/apple/';

function userCredentialPrefix(userId: string): string {
  return `auth/users/${userId}/creds/`;
}

/**
 * Where an index entry lives.
 *
 * Apple gets one fixed slot per account because an account holds at most one
 * Apple link; passkeys are keyed by credential id. Derived from a stored entry
 * rather than from a request parameter — the id in `apple:<sub>` is not the key
 * it was written under.
 */
function credentialIndexKey(userId: string, entry: CredentialIndexEntry): string {
  return `${userCredentialPrefix(userId)}${entry.method === 'apple' ? 'apple' : entry.id}`;
}

/** Challenges are base64url already; anything else is not one we issued. */
function isSafeSegment(value: string): boolean {
  return /^[A-Za-z0-9_-]{1,512}$/.test(value);
}

export async function putChallenge(
  bucket: R2Bucket,
  challenge: StoredChallenge
): Promise<void> {
  await bucket.put(`${CHALLENGE_PREFIX}${challenge.challenge}`, JSON.stringify(challenge), {
    httpMetadata: { contentType: 'application/json' },
  });
}

/**
 * Read a challenge and burn it in the same call.
 *
 * Single use is the point: without the delete, a captured ceremony could be
 * replayed for as long as the TTL lasts.
 */
export async function takeChallenge(
  bucket: R2Bucket,
  challenge: string,
  now: number
): Promise<StoredChallenge | null> {
  if (!isSafeSegment(challenge)) return null;

  const key = `${CHALLENGE_PREFIX}${challenge}`;
  const object = await bucket.get(key);
  if (!object) return null;

  await bucket.delete(key);

  const stored = (await object.json()) as StoredChallenge;
  return stored.expiresAt > now ? stored : null;
}

export async function getPasskey(
  bucket: R2Bucket,
  credentialId: string
): Promise<StoredPasskey | null> {
  if (!isSafeSegment(credentialId)) return null;
  const object = await bucket.get(`${PASSKEY_PREFIX}${credentialId}`);
  return object ? ((await object.json()) as StoredPasskey) : null;
}

export async function putPasskey(bucket: R2Bucket, passkey: StoredPasskey): Promise<void> {
  const entry: CredentialIndexEntry = {
    id: passkey.credentialId,
    method: 'passkey',
    label: passkey.label,
    createdAt: passkey.createdAt,
  };
  await Promise.all([
    bucket.put(`${PASSKEY_PREFIX}${passkey.credentialId}`, JSON.stringify(passkey), {
      httpMetadata: { contentType: 'application/json' },
    }),
    bucket.put(credentialIndexKey(passkey.userId, entry), JSON.stringify(entry), {
      httpMetadata: { contentType: 'application/json' },
    }),
  ]);
}

/** Passkeys can report a signature counter; persist it so a clone is detectable. */
export async function updatePasskeyCounter(
  bucket: R2Bucket,
  passkey: StoredPasskey,
  counter: number
): Promise<void> {
  if (counter === passkey.counter) return;
  await bucket.put(
    `${PASSKEY_PREFIX}${passkey.credentialId}`,
    JSON.stringify({ ...passkey, counter }),
    { httpMetadata: { contentType: 'application/json' } }
  );
}

/**
 * Rename one credential. Nothing else about it changes.
 *
 * The passkey object carries a copy of the label, so it is rewritten too —
 * leaving it stale would make the two disagree, and a re-registration reading
 * the old copy would put the name back.
 *
 * Takes the entry rather than an id so the caller has already proved the
 * credential belongs to this account.
 */
export async function renameCredential(
  bucket: R2Bucket,
  userId: string,
  entry: CredentialIndexEntry,
  label: string | null
): Promise<CredentialIndexEntry> {
  const updated: CredentialIndexEntry = { ...entry, label };
  const writes: Promise<unknown>[] = [
    bucket.put(credentialIndexKey(userId, entry), JSON.stringify(updated), {
      httpMetadata: { contentType: 'application/json' },
    }),
  ];

  if (entry.method === 'passkey') {
    const passkey = await getPasskey(bucket, entry.id);
    if (passkey) {
      writes.push(
        bucket.put(`${PASSKEY_PREFIX}${entry.id}`, JSON.stringify({ ...passkey, label }), {
          httpMetadata: { contentType: 'application/json' },
        })
      );
    }
  }

  await Promise.all(writes);
  return updated;
}

export async function deletePasskey(
  bucket: R2Bucket,
  userId: string,
  credentialId: string
): Promise<void> {
  await bucket.delete([
    `${PASSKEY_PREFIX}${credentialId}`,
    `${userCredentialPrefix(userId)}${credentialId}`,
  ]);
}

export async function getAppleLink(bucket: R2Bucket, subject: string): Promise<string | null> {
  const object = await bucket.get(`${APPLE_PREFIX}${encodeURIComponent(subject)}`);
  if (!object) return null;
  const parsed = (await object.json()) as { userId?: string };
  return typeof parsed.userId === 'string' ? parsed.userId : null;
}

export async function putAppleLink(
  bucket: R2Bucket,
  subject: string,
  userId: string,
  now: number
): Promise<void> {
  const entry: CredentialIndexEntry = {
    id: `apple:${subject}`,
    method: 'apple',
    label: null,
    createdAt: now,
  };
  await Promise.all([
    bucket.put(
      `${APPLE_PREFIX}${encodeURIComponent(subject)}`,
      JSON.stringify({ userId, linkedAt: now }),
      { httpMetadata: { contentType: 'application/json' } }
    ),
    bucket.put(credentialIndexKey(userId, entry), JSON.stringify(entry), {
      httpMetadata: { contentType: 'application/json' },
    }),
  ]);
}

export async function deleteAppleLink(
  bucket: R2Bucket,
  userId: string,
  subject: string
): Promise<void> {
  await bucket.delete([
    `${APPLE_PREFIX}${encodeURIComponent(subject)}`,
    `${userCredentialPrefix(userId)}apple`,
  ]);
}

/** Everything that can reach this account. Drives the Settings list. */
export async function listCredentials(
  bucket: R2Bucket,
  userId: string
): Promise<CredentialIndexEntry[]> {
  const entries: CredentialIndexEntry[] = [];
  let cursor: string | undefined;

  do {
    const listed: R2Objects = await bucket.list({
      prefix: userCredentialPrefix(userId),
      limit: 1000,
      cursor,
    });
    const loaded = await Promise.all(
      listed.objects.map(async (object) => {
        const body = await bucket.get(object.key);
        return body ? ((await body.json()) as CredentialIndexEntry) : null;
      })
    );
    for (const entry of loaded) if (entry) entries.push(entry);
    cursor = listed.truncated ? listed.cursor : undefined;
  } while (cursor);

  return entries.sort((a, b) => a.createdAt - b.createdAt);
}

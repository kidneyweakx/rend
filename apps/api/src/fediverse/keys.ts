// Per-actor RSA keys. ActivityPub servers authenticate each other with HTTP
// Signatures, so every xrend account that federates needs a keypair.
//
// Generated lazily on first use and stored at `fediverse/keys/<userId>.json`.
// The private key never leaves the Worker: it is only ever imported to sign an
// outgoing request.

import { preferredUsername } from './config';

interface StoredKeyPair {
  userId: string;
  publicKeyPem: string;
  privateKeyPem: string;
  createdAt: number;
}

const ALGORITHM = {
  name: 'RSASSA-PKCS1-v1_5',
  modulusLength: 2048,
  publicExponent: new Uint8Array([1, 0, 1]),
  hash: 'SHA-256',
} as const;

function keyStorageKey(userId: string): string {
  return `fediverse/keys/${userId}.json`;
}

function toPem(der: ArrayBuffer, label: 'PUBLIC KEY' | 'PRIVATE KEY'): string {
  const bytes = new Uint8Array(der);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  const body = btoa(binary).replace(/(.{64})/g, '$1\n').trim();
  return `-----BEGIN ${label}-----\n${body}\n-----END ${label}-----\n`;
}

function fromPem(pem: string): Uint8Array {
  const body = pem
    .replace(/-----BEGIN [^-]+-----/, '')
    .replace(/-----END [^-]+-----/, '')
    .replace(/\s+/g, '');
  const binary = atob(body);
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

async function generate(userId: string, now: number): Promise<StoredKeyPair> {
  // `generateKey` is typed as returning a key *or* a pair; RSASSA always yields
  // a pair, and `exportKey` is typed as ArrayBuffer-or-JWK for the same reason.
  const pair = (await crypto.subtle.generateKey(ALGORITHM, true, [
    'sign',
    'verify',
  ])) as CryptoKeyPair;

  const [spki, pkcs8] = await Promise.all([
    crypto.subtle.exportKey('spki', pair.publicKey) as Promise<ArrayBuffer>,
    crypto.subtle.exportKey('pkcs8', pair.privateKey) as Promise<ArrayBuffer>,
  ]);

  return {
    userId,
    publicKeyPem: toPem(spki, 'PUBLIC KEY'),
    privateKeyPem: toPem(pkcs8, 'PRIVATE KEY'),
    createdAt: now,
  };
}

/**
 * Read this actor's keypair, generating one the first time.
 *
 * Two concurrent first-time callers can both generate; the second `put` wins and
 * the first key is discarded before anything has published it, so the only cost
 * is a wasted keygen.
 */
export async function ensureKeyPair(bucket: R2Bucket, userId: string): Promise<StoredKeyPair> {
  const key = keyStorageKey(userId);
  const existing = await bucket.get(key);
  if (existing) return (await existing.json()) as StoredKeyPair;

  const generated = await generate(userId, Date.now());
  await bucket.put(key, JSON.stringify(generated), {
    httpMetadata: { contentType: 'application/json' },
  });
  return generated;
}

export async function publicKeyPemFor(bucket: R2Bucket, userId: string): Promise<string> {
  return (await ensureKeyPair(bucket, userId)).publicKeyPem;
}

export async function importPrivateKey(privateKeyPem: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    'pkcs8',
    fromPem(privateKeyPem) as unknown as ArrayBuffer,
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['sign']
  );
}

export async function importPublicKey(publicKeyPem: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    'spki',
    fromPem(publicKeyPem) as unknown as ArrayBuffer,
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['verify']
  );
}

/** `https://xrend.example/ap/users/u123#main-key` — the keyId other servers cite. */
export function keyIdFor(origin: string, userId: string): string {
  return `${origin}/ap/users/${preferredUsername(userId)}#main-key`;
}

// HTTP Signatures (draft-cavage-http-signatures-12), the dialect Mastodon and
// Threads actually speak.
//
// Signing string is the covered headers, one per line, lowercased name, `: `,
// value — with `(request-target)` as a synthetic first line holding
// `<method> <path>`. POSTs also cover `digest`, which is `SHA-256=<base64>` of
// the exact body bytes.
//
// Verification fetches the sender's actor to get its public key. That fetch is
// the one place an attacker controls the URL, so it is https-only and the key
// id must live on the same origin as the actor that signed.

import { ACTIVITY_JSON } from './config';
import { importPrivateKey, importPublicKey } from './keys';

const encoder = new TextEncoder();

function base64(bytes: ArrayBuffer): string {
  let binary = '';
  for (const byte of new Uint8Array(bytes)) binary += String.fromCharCode(byte);
  return btoa(binary);
}

export async function digestHeader(body: string): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', encoder.encode(body));
  return `SHA-256=${base64(hash)}`;
}

function signingString(
  method: string,
  path: string,
  headers: Record<string, string>,
  covered: readonly string[]
): string {
  return covered
    .map((name) =>
      name === '(request-target)'
        ? `(request-target): ${method.toLowerCase()} ${path}`
        : `${name}: ${headers[name] ?? ''}`
    )
    .join('\n');
}

export interface SignedRequest {
  url: string;
  headers: Record<string, string>;
  body: string;
}

/** Build a signed POST for delivering an activity to a remote inbox. */
export async function signRequest(
  inboxUrl: string,
  body: string,
  keyId: string,
  privateKeyPem: string
): Promise<SignedRequest> {
  const url = new URL(inboxUrl);
  const headers: Record<string, string> = {
    host: url.host,
    date: new Date().toUTCString(),
    digest: await digestHeader(body),
    'content-type': ACTIVITY_JSON,
  };

  const covered = ['(request-target)', 'host', 'date', 'digest', 'content-type'] as const;
  const signature = await crypto.subtle.sign(
    'RSASSA-PKCS1-v1_5',
    await importPrivateKey(privateKeyPem),
    encoder.encode(signingString('post', `${url.pathname}${url.search}`, headers, covered))
  );

  return {
    url: inboxUrl,
    body,
    headers: {
      ...headers,
      signature:
        `keyId="${keyId}",algorithm="rsa-sha256",` +
        `headers="${covered.join(' ')}",signature="${base64(signature)}"`,
    },
  };
}

interface ParsedSignature {
  keyId: string;
  headers: string[];
  signature: string;
}

function parseSignatureHeader(header: string): ParsedSignature | null {
  const fields = new Map<string, string>();
  for (const match of header.matchAll(/(\w+)="([^"]*)"/g)) {
    if (match[1] && match[2] !== undefined) fields.set(match[1], match[2]);
  }

  const keyId = fields.get('keyId');
  const signature = fields.get('signature');
  const headers = (fields.get('headers') ?? 'date').split(' ').filter(Boolean);
  if (!keyId || !signature) return null;

  const algorithm = fields.get('algorithm');
  // RSA-SHA256, named either way. `hs2019` is the later draft's "look at the
  // key" placeholder, and what several servers send for exactly the RSA
  // PKCS#1 v1.5 / SHA-256 signature Mastodon makes. It is accepted only
  // because verification then imports the actor's key *as* an RSA key: an
  // Ed25519 or ECDSA key fails that import and the request is refused, rather
  // than being checked with an algorithm it was never signed with. Every other
  // name is refused outright.
  if (algorithm && algorithm !== 'rsa-sha256' && algorithm !== 'hs2019') return null;
  // `(created)` and `(expires)` are hs2019 pseudo-headers this verifier does not
  // reconstruct. Covering them would make the signing string ours to guess.
  if (headers.some((name) => name === '(created)' || name === '(expires)')) return null;

  return { keyId, headers, signature };
}

interface RemoteActorKey {
  actorId: string;
  publicKeyPem: string;
  inbox: string | null;
  sharedInbox: string | null;
  handle: string | null;
}

/** Fetch the actor document a keyId points at and pull its public key out. */
export async function fetchActorKey(keyId: string): Promise<RemoteActorKey | null> {
  let url: URL;
  try {
    url = new URL(keyId);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:') return null;

  const response = await fetch(url.toString(), {
    headers: { accept: ACTIVITY_JSON },
    signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) return null;

  const actor = (await response.json()) as {
    id?: string;
    inbox?: string;
    preferredUsername?: string;
    endpoints?: { sharedInbox?: string };
    publicKey?: { id?: string; owner?: string; publicKeyPem?: string };
  };

  const publicKeyPem = actor.publicKey?.publicKeyPem;
  const actorIdValue = actor.id;
  if (!publicKeyPem || !actorIdValue) return null;

  // The key must belong to an actor on the same origin as the key id. Without
  // this an attacker could sign with their own key while citing someone else's.
  if (new URL(actorIdValue).origin !== url.origin) return null;

  return {
    actorId: actorIdValue,
    publicKeyPem,
    inbox: actor.inbox ?? null,
    sharedInbox: actor.endpoints?.sharedInbox ?? null,
    handle: actor.preferredUsername ? `@${actor.preferredUsername}@${url.host}` : null,
  };
}

/** How far out of date a `Date` header may be before the request is refused. */
const MAX_CLOCK_SKEW_MS = 5 * 60 * 1000;

export interface VerifiedSender {
  actorId: string;
  inbox: string | null;
  sharedInbox: string | null;
  handle: string | null;
}

/**
 * Verify an inbound signed request. Returns the sender, or `null` if anything at
 * all is off — a partially verified request is an unverified request.
 */
export async function verifySignature(
  request: Request,
  rawBody: string
): Promise<VerifiedSender | null> {
  const header = request.headers.get('signature');
  if (!header) return null;

  const parsed = parseSignatureHeader(header);
  if (!parsed) return null;

  // A signature that does not cover the target or the body proves nothing about
  // either, so both are mandatory.
  if (!parsed.headers.includes('(request-target)')) return null;
  if (!parsed.headers.includes('digest')) return null;
  if (!parsed.headers.includes('date')) return null;

  const dateHeader = request.headers.get('date');
  if (!dateHeader) return null;
  const skew = Math.abs(Date.now() - Date.parse(dateHeader));
  if (!Number.isFinite(skew) || skew > MAX_CLOCK_SKEW_MS) return null;

  // The digest must match the bytes we are about to act on, or the signature is
  // over a body somebody else wrote.
  if (request.headers.get('digest') !== (await digestHeader(rawBody))) return null;

  const sender = await fetchActorKey(parsed.keyId);
  if (!sender) return null;

  const url = new URL(request.url);
  const headers: Record<string, string> = {};
  for (const name of parsed.headers) {
    if (name === '(request-target)') continue;
    headers[name] = request.headers.get(name) ?? '';
  }

  let publicKey: CryptoKey;
  let signature: Uint8Array;
  try {
    // Throws for anything that is not an RSA key — which is the whole of what
    // makes accepting `hs2019` safe. See `parseSignatureHeader`.
    publicKey = await importPublicKey(sender.publicKeyPem);
    signature = Uint8Array.from(atob(parsed.signature), (char) => char.charCodeAt(0));
  } catch {
    return null;
  }
  const valid = await crypto.subtle.verify(
    'RSASSA-PKCS1-v1_5',
    publicKey,
    signature as unknown as ArrayBuffer,
    encoder.encode(
      signingString(request.method, `${url.pathname}${url.search}`, headers, parsed.headers)
    )
  );

  return valid ? sender : null;
}

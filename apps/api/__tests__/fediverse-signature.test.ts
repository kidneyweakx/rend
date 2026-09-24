import { afterEach, describe, expect, test } from 'bun:test';
import { signRequest, verifySignature } from '../src/fediverse/signature';

const INBOX = 'https://xrend.example/ap/inbox';
const KEY_ID = 'https://mastodon.social/users/someone#main-key';
const ACTOR_ID = 'https://mastodon.social/users/someone';

async function makeKeyPair() {
  const pair = (await crypto.subtle.generateKey(
    {
      name: 'RSASSA-PKCS1-v1_5',
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: 'SHA-256',
    },
    true,
    ['sign', 'verify']
  )) as CryptoKeyPair;

  const toPem = (der: ArrayBuffer, label: string) => {
    let binary = '';
    for (const byte of new Uint8Array(der)) binary += String.fromCharCode(byte);
    return `-----BEGIN ${label}-----\n${btoa(binary).replace(/(.{64})/g, '$1\n').trim()}\n-----END ${label}-----\n`;
  };

  return {
    publicKeyPem: toPem(
      (await crypto.subtle.exportKey('spki', pair.publicKey)) as ArrayBuffer,
      'PUBLIC KEY'
    ),
    privateKeyPem: toPem(
      (await crypto.subtle.exportKey('pkcs8', pair.privateKey)) as ArrayBuffer,
      'PRIVATE KEY'
    ),
  };
}

const realFetch = globalThis.fetch;

/** Serve one actor document, so verification has a key to look up. */
function stubActor(publicKeyPem: string, overrides: Record<string, unknown> = {}) {
  globalThis.fetch = (async () =>
    new Response(
      JSON.stringify({
        id: ACTOR_ID,
        inbox: `${ACTOR_ID}/inbox`,
        preferredUsername: 'someone',
        publicKey: { id: KEY_ID, owner: ACTOR_ID, publicKeyPem },
        ...overrides,
      }),
      { headers: { 'content-type': 'application/activity+json' } }
    )) as unknown as typeof fetch;
}

function inboxRequest(signed: { headers: Record<string, string>; body: string }): Request {
  return new Request(INBOX, { method: 'POST', headers: signed.headers, body: signed.body });
}

afterEach(() => {
  globalThis.fetch = realFetch;
});

describe('signRequest → verifySignature', () => {
  test('a request we signed verifies back to its sender', async () => {
    const { publicKeyPem, privateKeyPem } = await makeKeyPair();
    stubActor(publicKeyPem);

    const body = JSON.stringify({ type: 'Follow', actor: ACTOR_ID });
    const signed = await signRequest(INBOX, body, KEY_ID, privateKeyPem);

    const sender = await verifySignature(inboxRequest(signed), body);
    expect(sender?.actorId).toBe(ACTOR_ID);
    expect(sender?.handle).toBe('@someone@mastodon.social');
  });

  test('a tampered body is rejected — the digest no longer matches', async () => {
    const { publicKeyPem, privateKeyPem } = await makeKeyPair();
    stubActor(publicKeyPem);

    const body = JSON.stringify({ type: 'Follow', actor: ACTOR_ID });
    const signed = await signRequest(INBOX, body, KEY_ID, privateKeyPem);

    const tampered = JSON.stringify({ type: 'Delete', actor: ACTOR_ID });
    expect(await verifySignature(inboxRequest(signed), tampered)).toBeNull();
  });

  test('a signature made with a different key is rejected', async () => {
    const attacker = await makeKeyPair();
    const victim = await makeKeyPair();
    // The actor document serves the victim's key; the request is signed with the
    // attacker's. This is the whole point of the check.
    stubActor(victim.publicKeyPem);

    const body = JSON.stringify({ type: 'Follow', actor: ACTOR_ID });
    const signed = await signRequest(INBOX, body, KEY_ID, attacker.privateKeyPem);

    expect(await verifySignature(inboxRequest(signed), body)).toBeNull();
  });

  test('a key hosted on a different origin than the actor is rejected', async () => {
    const { publicKeyPem, privateKeyPem } = await makeKeyPair();
    stubActor(publicKeyPem, { id: 'https://evil.example/users/someone' });

    const body = JSON.stringify({ type: 'Follow' });
    const signed = await signRequest(INBOX, body, KEY_ID, privateKeyPem);

    expect(await verifySignature(inboxRequest(signed), body)).toBeNull();
  });

  test('an unsigned request is rejected', async () => {
    const request = new Request(INBOX, { method: 'POST', body: '{}' });
    expect(await verifySignature(request, '{}')).toBeNull();
  });

  test('a stale Date is rejected, so a captured request cannot be replayed', async () => {
    const { publicKeyPem, privateKeyPem } = await makeKeyPair();
    stubActor(publicKeyPem);

    const body = '{}';
    const signed = await signRequest(INBOX, body, KEY_ID, privateKeyPem);
    signed.headers.date = new Date(Date.now() - 60 * 60 * 1000).toUTCString();

    expect(await verifySignature(inboxRequest(signed), body)).toBeNull();
  });

  test('a signature that does not cover the digest is rejected', async () => {
    const { publicKeyPem, privateKeyPem } = await makeKeyPair();
    stubActor(publicKeyPem);

    const body = '{}';
    const signed = await signRequest(INBOX, body, KEY_ID, privateKeyPem);
    signed.headers.signature = signed.headers.signature!.replace(
      'headers="(request-target) host date digest content-type"',
      'headers="(request-target) host date"'
    );

    expect(await verifySignature(inboxRequest(signed), body)).toBeNull();
  });

  test('an algorithm we do not implement is rejected rather than assumed', async () => {
    const { publicKeyPem, privateKeyPem } = await makeKeyPair();
    stubActor(publicKeyPem);

    const body = '{}';
    const signed = await signRequest(INBOX, body, KEY_ID, privateKeyPem);
    signed.headers.signature = signed.headers.signature!.replace(
      'algorithm="rsa-sha256"',
      'algorithm="ed25519"'
    );

    expect(await verifySignature(inboxRequest(signed), body)).toBeNull();
  });

  test('hs2019 over an RSA key verifies as the rsa-sha256 signature it is', async () => {
    const { publicKeyPem, privateKeyPem } = await makeKeyPair();
    stubActor(publicKeyPem);

    const body = '{}';
    const signed = await signRequest(INBOX, body, KEY_ID, privateKeyPem);
    signed.headers.signature = signed.headers.signature!.replace(
      'algorithm="rsa-sha256"',
      'algorithm="hs2019"'
    );

    expect((await verifySignature(inboxRequest(signed), body))?.actorId).toBe(ACTOR_ID);
  });

  test('hs2019 is refused when the actor key is not RSA', async () => {
    const { privateKeyPem } = await makeKeyPair();
    const ed = (await crypto.subtle.generateKey({ name: 'Ed25519' }, true, [
      'sign',
      'verify',
    ])) as CryptoKeyPair;
    const der = new Uint8Array((await crypto.subtle.exportKey('spki', ed.publicKey)) as ArrayBuffer);
    let binary = '';
    for (const byte of der) binary += String.fromCharCode(byte);
    stubActor(`-----BEGIN PUBLIC KEY-----\n${btoa(binary)}\n-----END PUBLIC KEY-----\n`);

    const body = '{}';
    const signed = await signRequest(INBOX, body, KEY_ID, privateKeyPem);
    signed.headers.signature = signed.headers.signature!.replace(
      'algorithm="rsa-sha256"',
      'algorithm="hs2019"'
    );

    expect(await verifySignature(inboxRequest(signed), body)).toBeNull();
  });

  test('a non-https key id is never fetched', async () => {
    let fetched = false;
    globalThis.fetch = (async () => {
      fetched = true;
      return new Response('{}');
    }) as unknown as typeof fetch;

    const { privateKeyPem } = await makeKeyPair();
    const body = '{}';
    const signed = await signRequest(INBOX, body, 'http://mastodon.social/x#main-key', privateKeyPem);

    expect(await verifySignature(inboxRequest(signed), body)).toBeNull();
    expect(fetched).toBe(false);
  });
});

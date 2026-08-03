import { describe, expect, test } from 'bun:test';
import { appleConfig, webAuthnConfig } from '../src/auth/config';
import type { Env } from '../src/env';

const env = (overrides: Partial<Env> = {}): Env =>
  ({ REND_BUCKET: {}, SESSION_SECRET: 's', ...overrides }) as Env;

describe('webAuthnConfig', () => {
  test('is null when neither the rpID nor the federation domain is set', () => {
    expect(webAuthnConfig(env())).toBeNull();
  });

  test('falls back to the federation domain so the two cannot drift', () => {
    expect(webAuthnConfig(env({ FEDIVERSE_DOMAIN: 'rend.example' }))?.rpID).toBe('rend.example');
  });

  test('an explicit rpID wins over the federation domain', () => {
    const config = webAuthnConfig(
      env({ FEDIVERSE_DOMAIN: 'social.example', WEBAUTHN_RP_ID: 'app.example' })
    );
    expect(config?.rpID).toBe('app.example');
  });

  test('strips a scheme or trailing slash rather than producing a broken rpID', () => {
    expect(webAuthnConfig(env({ WEBAUTHN_RP_ID: 'https://rend.example/' }))?.rpID).toBe(
      'rend.example'
    );
  });

  test('always accepts https on the rpID as an origin', () => {
    expect(webAuthnConfig(env({ WEBAUTHN_RP_ID: 'rend.example' }))?.origins).toEqual([
      'https://rend.example',
    ]);
  });

  test('android origins are added, since they cannot be derived from the domain', () => {
    const config = webAuthnConfig(
      env({
        WEBAUTHN_RP_ID: 'rend.example',
        WEBAUTHN_EXTRA_ORIGINS: 'android:apk-key-hash:abc, android:apk-key-hash:def',
      })
    );
    expect(config?.origins).toEqual([
      'https://rend.example',
      'android:apk-key-hash:abc',
      'android:apk-key-hash:def',
    ]);
  });
});

describe('appleConfig', () => {
  test('is null when no audience is configured, so the route 404s', () => {
    expect(appleConfig(env())).toBeNull();
    expect(appleConfig(env({ APPLE_AUDIENCES: '  ' }))).toBeNull();
  });

  test('accepts a bundle id and a services id together', () => {
    expect(appleConfig(env({ APPLE_AUDIENCES: 'gg.solidarity.rend, gg.solidarity.web' }))).toEqual(
      { audiences: ['gg.solidarity.rend', 'gg.solidarity.web'] }
    );
  });
});

import { describe, expect, test } from 'bun:test';
import { appleConfig, webAuthnConfig } from '../src/auth/config';
import type { Env } from '../src/env';

const env = (overrides: Partial<Env> = {}): Env =>
  ({ XREND_BUCKET: {}, SESSION_SECRET: 's', ...overrides }) as Env;

describe('webAuthnConfig', () => {
  test('is null when neither the rpID nor the federation domain is set', () => {
    expect(webAuthnConfig(env())).toBeNull();
  });

  test('falls back to the federation domain so the two cannot drift', () => {
    expect(webAuthnConfig(env({ FEDIVERSE_DOMAIN: 'xrend.example' }))?.rpID).toBe('xrend.example');
  });

  test('an explicit rpID wins over the federation domain', () => {
    const config = webAuthnConfig(
      env({ FEDIVERSE_DOMAIN: 'social.example', WEBAUTHN_RP_ID: 'app.example' })
    );
    expect(config?.rpID).toBe('app.example');
  });

  test('strips a scheme or trailing slash rather than producing a broken rpID', () => {
    expect(webAuthnConfig(env({ WEBAUTHN_RP_ID: 'https://xrend.example/' }))?.rpID).toBe(
      'xrend.example'
    );
  });

  test('always accepts https on the rpID as an origin', () => {
    expect(webAuthnConfig(env({ WEBAUTHN_RP_ID: 'xrend.example' }))?.origins).toEqual([
      'https://xrend.example',
    ]);
  });

  test('android origins are added, since they cannot be derived from the domain', () => {
    const config = webAuthnConfig(
      env({
        WEBAUTHN_RP_ID: 'xrend.example',
        WEBAUTHN_EXTRA_ORIGINS: 'android:apk-key-hash:abc, android:apk-key-hash:def',
      })
    );
    expect(config?.origins).toEqual([
      'https://xrend.example',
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
    expect(appleConfig(env({ APPLE_AUDIENCES: 'gg.solidarity.xrend, gg.solidarity.web' }))).toEqual(
      { audiences: ['gg.solidarity.xrend', 'gg.solidarity.web'] }
    );
  });
});

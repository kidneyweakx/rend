import { Ionicons } from '@expo/vector-icons';
import * as AppleAuthentication from 'expo-apple-authentication';
import { useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  ThemedButton,
  ThemedIconButton,
  ThemedText,
  readableTextOn,
} from '../components/themed';
import { IconSize, Radius, Spacing, bottomPad } from '../constants/DesignSystem';
import { useTheme } from '../context/ThemeContext';
import {
  AuthError,
  devSignIn,
  isAppleSupported,
  isDevSignInAvailable,
  isPasskeySupported,
  registerPasskey,
  signInWithApple,
  signInWithPasskey,
  type AuthFailure,
} from '../libs/auth';
import { useGuest } from '../libs/auth/use-guest';
import { enterGuestMode } from '../libs/api/session';
import { useT, type TranslationKey } from '../libs/i18n';

/**
 * The only screen you see signed out.
 *
 * Passkey first, because it is the one that survives a new phone without any
 * third party involved. Apple sits underneath for people who would rather not
 * think about what a passkey is.
 */
export default function SignInScreen() {
  const t = useT();
  const router = useRouter();
  const { theme, isDark } = useTheme();
  const insets = useSafeAreaInsets();
  const guest = useGuest();
  // Is this screen sitting on top of something? True when a guest pushed it
  // from a write action, false on a cold start where it is the whole app.
  const dismissible = router.canGoBack();

  const [busy, setBusy] = useState<'passkey' | 'passkey-new' | 'apple' | 'dev' | null>(null);
  const [failure, setFailure] = useState<AuthFailure | null>(null);
  const [appleAvailable, setAppleAvailable] = useState(false);

  const passkeyAvailable = isPasskeySupported();

  useEffect(() => {
    let alive = true;
    void isAppleSupported().then((available) => {
      if (alive) setAppleAvailable(available);
    });
    return () => {
      alive = false;
    };
  }, []);

  /**
   * Walk into the app once guest mode is on.
   *
   * `Stack.Protected` redirects when a guard goes *false* — it drops the screen
   * you are standing on. Turning one true only makes routes reachable, and this
   * screen's own guard (`session === null`) is still true, so nothing moves on
   * its own. Without this, 「先看看」 sets the flag, hides itself, and leaves
   * you on an unchanged sign-in screen.
   *
   * It has to be an effect rather than part of the press handler: the tabs do
   * not exist as a route until the root layout has re-rendered against the new
   * flag, and `replace` cannot navigate to something that is not there yet.
   *
   * `dismissible` keeps this to the cold-start case. A guest who tapped a write
   * action pushed this screen on top of the feed, and belongs back there.
   */
  useEffect(() => {
    if (guest && !dismissible) router.replace('/');
  }, [guest, dismissible, router]);

  const run = async (
    kind: 'passkey' | 'passkey-new' | 'apple' | 'dev',
    ceremony: () => Promise<unknown>
  ) => {
    if (busy) return;
    setBusy(kind);
    setFailure(null);
    try {
      await ceremony();
      // No navigation here: writing the session flips `useSession()` in the root
      // layout, and expo-router swaps the protected stack in.
    } catch (error) {
      // Cancelling is not a failure worth a red banner.
      const reason = error instanceof AuthError ? error.reason : 'unknown';
      setFailure(reason === 'cancelled' ? null : reason);
    } finally {
      setBusy(null);
    }
  };

  return (
    <View
      style={[
        styles.screen,
        {
          backgroundColor: theme.background.primary,
          paddingTop: insets.top + Spacing.xxl,
          paddingBottom: bottomPad(insets),
        },
      ]}>
      {/* Nothing to dismiss to on a cold start — this screen is the app. It
          only becomes dismissible once a guest is reading something behind it. */}
      {dismissible ? (
        <View style={styles.dismiss}>
          <ThemedIconButton
            accessibilityLabel={t('common.close')}
            variant="filled"
            onPress={() => router.back()}
            icon={(color, size) => <Ionicons name="close" size={size} color={color} />}
          />
        </View>
      ) : null}

      <View style={styles.hero}>
        <Text style={styles.emoji}>🫠</Text>
        <ThemedText variant="displayLarge" style={styles.centered}>
          xrend
        </ThemedText>
        <ThemedText variant="bodyMedium" tone="secondary" style={styles.centered}>
          {t('settings.slogan')}
        </ThemedText>
      </View>

      <View style={styles.actions}>
        {passkeyAvailable ? (
          <>
            <ThemedButton
              label={t('auth.passkey.create')}
              onPress={() => void run('passkey-new', registerPasskey)}
              size="lg"
              fullWidth
              loading={busy === 'passkey-new'}
              disabled={busy !== null && busy !== 'passkey-new'}
              icon={
                <Ionicons
                  name="key-outline"
                  size={IconSize.sm}
                  // Same helper `ThemedButton` uses for its label, so the icon
                  // and the text next to it can never disagree on a pale accent.
                  color={readableTextOn(theme.accent)}
                />
              }
            />
            <ThemedButton
              label={t('auth.passkey.signIn')}
              onPress={() => void run('passkey', signInWithPasskey)}
              variant="secondary"
              size="lg"
              fullWidth
              loading={busy === 'passkey'}
              disabled={busy !== null && busy !== 'passkey'}
            />
          </>
        ) : (
          <ThemedText variant="bodySmall" tone="tertiary" style={styles.centered}>
            {t('auth.passkey.unsupported')}
          </ThemedText>
        )}

        {appleAvailable ? (
          <AppleAuthentication.AppleAuthenticationButton
            buttonType={AppleAuthentication.AppleAuthenticationButtonType.SIGN_IN}
            buttonStyle={
              isDark
                ? AppleAuthentication.AppleAuthenticationButtonStyle.WHITE
                : AppleAuthentication.AppleAuthenticationButtonStyle.BLACK
            }
            cornerRadius={999}
            style={styles.appleButton}
            onPress={() => void run('apple', signInWithApple)}
          />
        ) : null}

        {failure ? (
          <ThemedText variant="bodySmall" tone="error" style={styles.centered}>
            {t(`auth.error.${failure}` as TranslationKey)}
          </ThemedText>
        ) : null}

        {/* 「先看看」. Only offered on the way in — once someone is browsing as a
            guest this screen is reached by tapping a write action, and the way
            out of it is back to what they were reading, not deeper into it. */}
        {dismissible ? null : (
          <ThemedButton
            label={t('auth.browseFirst')}
            onPress={enterGuestMode}
            variant="ghost"
            disabled={busy !== null}
          />
        )}

        <ThemedText variant="captionSmall" tone="tertiary" style={styles.centered}>
          {t('auth.privacy')}
        </ThemedText>

        {/* Development only.

            What is actually guaranteed, measured against a clean-cache
            `expo export -p ios` with the secret set in .env.local:

              · the secret            — NOT in the bundle
              · the /v1/auth/dev path — NOT in the bundle
              · this label string     — IS in the bundle

            `__DEV__ && Boolean(process.env…)` folds to `false` at minify time,
            which takes `devSignIn`'s body — and with it the secret and the route
            — out of the output. The literal below survives because the call to
            `isDevSignInAvailable()` is not inlined across modules, so the JSX
            branch itself is retained. It simply never renders: `__DEV__` is
            false. Do not restate this as "Metro strips the branch"; it does not,
            and the safety does not depend on it. The server refusing the route
            without DEV_AUTH_SECRET is the backstop that does not rely on a
            minifier at all.

            Strings are hardcoded English rather than i18n keys because this is
            addressed to whoever is running the dev server, not to a user — the
            language picker has no bearing on it. That is the exception to rule
            11, not a loophole in it.

            Styled as an obvious debug affordance, never a third sign-in option. */}
        {isDevSignInAvailable() ? (
          <View style={[styles.devBox, { borderColor: theme.status.warning }]}>
            <ThemedText variant="captionSmall" tone="tertiary" style={styles.centered}>
              Dev build — simulators have no passkey. Requires __DEV__ and
              EXPO_PUBLIC_DEV_AUTH_SECRET.
            </ThemedText>
            <ThemedButton
              label="Skip sign-in (dev)"
              onPress={() => void run('dev', () => devSignIn())}
              variant="outline"
              size="sm"
              fullWidth
              accent={theme.status.warning}
              loading={busy === 'dev'}
              disabled={busy !== null && busy !== 'dev'}
            />
          </View>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    justifyContent: 'space-between',
    paddingHorizontal: Spacing.screenPadding,
  },
  dismiss: {
    alignItems: 'flex-start',
  },
  hero: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: Spacing.sm,
  },
  emoji: {
    fontSize: 76,
    lineHeight: 92,
  },
  actions: {
    gap: Spacing.sm,
    paddingBottom: Spacing.lg,
  },
  appleButton: {
    // Matches ThemedButton size="lg" so the stack does not step.
    height: 54,
    width: '100%',
  },
  devBox: {
    gap: Spacing.xs,
    marginTop: Spacing.md,
    padding: Spacing.sm,
    borderRadius: Radius.md,
    borderWidth: 1,
    borderStyle: 'dashed',
  },
  centered: {
    textAlign: 'center',
  },
});

import { Ionicons } from '@expo/vector-icons';
import * as AppleAuthentication from 'expo-apple-authentication';
import { useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ThemedButton, ThemedText } from '../components/themed';
import { IconSize, Spacing, bottomPad } from '../constants/DesignSystem';
import { useTheme } from '../context/ThemeContext';
import {
  AuthError,
  isAppleSupported,
  isPasskeySupported,
  registerPasskey,
  signInWithApple,
  signInWithPasskey,
  type AuthFailure,
} from '../libs/auth';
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
  const { theme, isDark } = useTheme();
  const insets = useSafeAreaInsets();

  const [busy, setBusy] = useState<'passkey' | 'passkey-new' | 'apple' | null>(null);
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

  const run = async (kind: 'passkey' | 'passkey-new' | 'apple', ceremony: () => Promise<unknown>) => {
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
      <View style={styles.hero}>
        <Text style={styles.emoji}>🫠</Text>
        <ThemedText variant="displayLarge" style={styles.centered}>
          rend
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
                  color={theme.background.primary}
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

        <ThemedText variant="captionSmall" tone="tertiary" style={styles.centered}>
          {t('auth.privacy')}
        </ThemedText>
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
  centered: {
    textAlign: 'center',
  },
});

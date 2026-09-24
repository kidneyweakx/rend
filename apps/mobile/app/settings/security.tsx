import { AuthCredentialListSchema, CREDENTIAL_LABEL_MAX, type AuthCredential } from '@repo/core';
import { Stack, router } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { Alert, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { RenameSheet } from '../../components/settings/RenameSheet';
import { SettingsRow, SettingsSection } from '../../components/settings/SettingsList';
import { SwipeToRemove } from '../../components/settings/SwipeToRemove';
import { ThemedButton, ThemedText } from '../../components/themed';
import { Spacing, bottomPad } from '../../constants/DesignSystem';
import { apiRequest } from '../../libs/api/client';
import { requireToken } from '../../libs/api/session';
import { signOutWithPush } from '../../libs/push/native';
import {
  AuthError,
  authFailureFrom,
  deleteAccount,
  isAppleSupported,
  registerPasskey,
  signInWithApple,
  signOutOtherDevices,
  type AuthFailure,
} from '../../libs/auth';
import { useSession } from '../../libs/auth/use-session';
import { useT, type TranslationKey } from '../../libs/i18n';

/**
 * Anything that went wrong, as something we have words for.
 *
 * Every `AuthFailure` has an `auth.error.*` string; a raw API code like
 * `not_found` does not, and would put a missing key on screen.
 */
function failureFor(caught: unknown): AuthFailure {
  return caught instanceof AuthError ? caught.reason : authFailureFrom(caught);
}

/** What the rename sheet is working on, if it is open at all. */
interface RenameState {
  credential: AuthCredential;
  busy: boolean;
  error: AuthFailure | null;
}

/**
 * Every way into this account, and how to add or remove one.
 *
 * The count matters more than it looks: an account with a single credential is
 * one lost phone away from being gone for good, so that case gets a warning
 * rather than a quiet number.
 */
export default function SecurityScreen() {
  const t = useT();
  const insets = useSafeAreaInsets();
  const session = useSession();

  const [credentials, setCredentials] = useState<AuthCredential[] | null>(null);
  const [error, setError] = useState<AuthFailure | null>(null);
  const [busy, setBusy] = useState(false);
  const [deleteFailed, setDeleteFailed] = useState(false);
  const [appleAvailable, setAppleAvailable] = useState(false);
  // Confirmation is worth showing: the whole action is invisible from this
  // device, so without it there is nothing to tell you it worked.
  const [signedOutOthers, setSignedOutOthers] = useState(false);
  const [rename, setRename] = useState<RenameState | null>(null);

  const load = useCallback(async () => {
    try {
      const response = await apiRequest('/v1/auth/credentials', {
        token: requireToken(),
        schema: AuthCredentialListSchema,
      });
      setCredentials(response.credentials);
      setError(null);
    } catch (caught) {
      setError(failureFor(caught));
    }
  }, []);

  useEffect(() => {
    void load();
    void isAppleSupported().then(setAppleAvailable);
  }, [load]);

  const add = async (ceremony: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await ceremony();
      await load();
    } catch (caught) {
      const reason = failureFor(caught);
      if (reason !== 'cancelled') setError(reason);
    } finally {
      setBusy(false);
    }
  };

  /** What the row calls this credential — the given name, else what kind it is. */
  const nameOf = (credential: AuthCredential): string =>
    credential.label ?? t(`settings.security.${credential.method}` as TranslationKey);

  const remove = (credential: AuthCredential) => {
    Alert.alert(t('settings.security.remove'), nameOf(credential), [
      { text: t('common.cancel'), style: 'cancel' },
      {
        text: t('settings.security.remove'),
        style: 'destructive',
        onPress: () => {
          void (async () => {
            try {
              await apiRequest(`/v1/auth/credentials/${encodeURIComponent(credential.id)}`, {
                method: 'DELETE',
                token: requireToken(),
              });
              await load();
            } catch (caught) {
              setError(failureFor(caught));
            }
          })();
        },
      },
    ]);
  };

  /**
   * Rename one credential.
   *
   * The server trims and folds a blank name back to "unnamed", so the list it
   * answers with replaces ours — showing the text as typed would be showing
   * something that is not what got stored.
   */
  const submitRename = (credential: AuthCredential, label: string) => {
    setRename({ credential, busy: true, error: null });
    void (async () => {
      try {
        const response = await apiRequest(
          `/v1/auth/credentials/${encodeURIComponent(credential.id)}`,
          {
            method: 'PATCH',
            body: { label: label.length > 0 ? label : null },
            token: requireToken(),
            schema: AuthCredentialListSchema,
          }
        );
        setCredentials(response.credentials);
        setRename(null);
      } catch (caught) {
        setRename({ credential, busy: false, error: failureFor(caught) });
      }
    })();
  };

  const onlyOne = (credentials?.length ?? 0) <= 1;

  /**
   * Confirmed, because it logs out real devices — but not spelled out the way
   * deletion is: nothing is destroyed here, and anyone locked out can sign back
   * in with their passkey.
   */
  const confirmSignOutOthers = () => {
    Alert.alert(t('settings.signOutOthers.confirm'), t('settings.signOutOthers.detail'), [
      { text: t('common.cancel'), style: 'cancel' },
      {
        text: t('settings.signOutOthers.action'),
        onPress: () => {
          void (async () => {
            setBusy(true);
            setError(null);
            try {
              await signOutOtherDevices();
              setSignedOutOthers(true);
            } catch (caught) {
              setError(failureFor(caught));
            } finally {
              setBusy(false);
            }
          })();
        },
      },
    ]);
  };

  /**
   * Two steps on purpose. This is irreversible and there is no recovery path —
   * the alert spells out exactly what goes, rather than asking "are you sure?"
   * about an unspecified amount of someone's writing.
   */
  const confirmDelete = () => {
    Alert.alert(t('settings.deleteAccount.confirm'), t('settings.deleteAccount.detail'), [
      { text: t('common.cancel'), style: 'cancel' },
      {
        text: t('settings.deleteAccount.action'),
        style: 'destructive',
        onPress: () => {
          void (async () => {
            setBusy(true);
            setError(null);
            try {
              await deleteAccount();
              // `deleteAccount` clears the session only once the server confirms
              // it finished, so reaching here means the account is really gone.
              router.dismissAll();
            } catch {
              setDeleteFailed(true);
            } finally {
              setBusy(false);
            }
          })();
        },
      },
    ]);
  };

  return (
    <>
      <Stack.Screen options={{ title: t('settings.security'), headerBackTitle: t('common.back') }} />
      <ScrollView
        contentContainerStyle={[
          styles.content,
          { paddingBottom: bottomPad(insets) + Spacing.xl },
        ]}>
        {credentials && onlyOne ? (
          <ThemedText variant="bodySmall" tone="error">
            {t('settings.security.onlyOne')}
          </ThemedText>
        ) : null}

        <SettingsSection title={t('settings.security')}>
          {/* No credentials is a real state — the dev sign-in path has none —
              and saying so beats rendering an empty card. */}
          {credentials === null ? (
            <SettingsRow icon="hourglass-outline" label={t('common.loading')} trailing="none" />
          ) : credentials.length === 0 ? (
            <SettingsRow icon="alert-circle-outline" label={t('settings.security.empty')} trailing="none" />
          ) : (
            credentials.map((credential) => (
              // Swiping reveals removal; tapping opens the name. The gesture is
              // the shortcut, never the only way — the hint under the section
              // says both out loud, because a hidden action is not an action.
              <SwipeToRemove
                key={credential.id}
                label={t('settings.security.remove')}
                enabled={!onlyOne}
                onRemove={() => remove(credential)}>
                <SettingsRow
                  icon={credential.method === 'apple' ? 'logo-apple' : 'key-outline'}
                  label={nameOf(credential)}
                  description={t('settings.security.added', {
                    date: new Date(credential.createdAt).toLocaleDateString(),
                  })}
                  onPress={() => setRename({ credential, busy: false, error: null })}
                  trailing="none"
                  haptic="selection"
                />
              </SwipeToRemove>
            ))
          )}
        </SettingsSection>

        {/* Only once there is something to do it to. Both sentences describe
            what this list can actually do right now — with a single credential
            there is no removing, and saying otherwise would be a dead promise. */}
        {credentials && credentials.length > 0 ? (
          <ThemedText variant="captionSmall" tone="tertiary" style={styles.hint}>
            {onlyOne ? t('settings.security.hint.renameOnly') : t('settings.security.hint')}
          </ThemedText>
        ) : null}

        <View style={styles.actions}>
          <ThemedButton
            label={t('settings.security.addPasskey')}
            onPress={() => void add(registerPasskey)}
            variant="secondary"
            fullWidth
            loading={busy}
          />
          {appleAvailable && !session?.authMethods.includes('apple') ? (
            <ThemedButton
              label={t('settings.security.addApple')}
              onPress={() => void add(signInWithApple)}
              variant="secondary"
              fullWidth
              disabled={busy}
            />
          ) : null}
        </View>

        {error ? (
          <ThemedText variant="bodySmall" tone="error">
            {t(`auth.error.${error}`)}
          </ThemedText>
        ) : null}

        {deleteFailed ? (
          <ThemedText variant="bodySmall" tone="error">
            {t('settings.deleteAccount.failed')}
          </ThemedText>
        ) : null}

        <SettingsSection title={t('settings.account')}>
          {/* For a phone you cannot get back. Ends every other session without
              touching the credentials, so the passkey that gets you back in
              still works — and this device keeps its own session. */}
          <SettingsRow
            icon="phone-portrait-outline"
            label={t('settings.signOutOthers')}
            description={
              signedOutOthers
                ? t('settings.signOutOthers.done')
                : t('settings.signOutOthers.help')
            }
            trailing="none"
            onPress={confirmSignOutOthers}
          />
          <SettingsRow
            icon="log-out-outline"
            label={t('settings.signOut')}
            description={t('settings.signOut.help')}
            trailing="none"
            disabled={busy}
            onPress={() => {
              setBusy(true);
              // Unregister this device's push token while the session can still
              // authenticate it, then clear the session (§15.3). Bounded, so an
              // unreachable server never keeps anyone signed in.
              void signOutWithPush().finally(() => {
                setBusy(false);
                // The root layout's guard flips as soon as MMKV changes; dismissing
                // this screen keeps the stack from animating out of a dead route.
                router.dismissAll();
              });
            }}
          />
          {/* Required by App Review 5.1.1(v), and reachable in two taps rather
              than buried — a deletion path nobody can find does not count. */}
          <SettingsRow
            icon="trash-outline"
            label={t('settings.deleteAccount')}
            description={t('settings.deleteAccount.help')}
            destructive
            trailing="none"
            onPress={confirmDelete}
          />
        </SettingsSection>
      </ScrollView>

      {/* Mounted only while renaming, and keyed by credential: the field seeds
          itself on mount, so it can never open holding the previous row's name. */}
      {rename ? (
        <RenameSheet
          key={rename.credential.id}
          title={t('settings.security.rename')}
          help={t('settings.security.rename.help')}
          initialValue={rename.credential.label ?? ''}
          placeholder={nameOf(rename.credential)}
          maxLength={CREDENTIAL_LABEL_MAX}
          busy={rename.busy}
          error={rename.error ? t(`auth.error.${rename.error}`) : undefined}
          onCancel={() => setRename(null)}
          onSave={(value) => submitRename(rename.credential, value)}
        />
      ) : null}
    </>

  );
}

const styles = StyleSheet.create({
  content: {
    gap: Spacing.lg,
    padding: Spacing.screenPadding,
  },
  actions: {
    gap: Spacing.xs,
  },
  hint: {
    paddingHorizontal: Spacing.xs,
  },
});

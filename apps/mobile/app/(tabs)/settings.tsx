import { ScrollView, StyleSheet, View } from 'react-native';
import Constants from 'expo-constants';
import { router } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  SettingsProfileCard,
  SettingsRow,
  SettingsSection,
  SettingsSwitchRow,
} from '../../components/settings/SettingsList';
import { ThemedButton, ThemedSurface, ThemedText } from '../../components/themed';
import { Spacing, tabBarBottomPad } from '../../constants/DesignSystem';
import { useTheme } from '../../context/ThemeContext';
import { useSession } from '../../libs/auth/use-session';
import { useI18n, useT } from '../../libs/i18n';
import { useCapybaraIndex, useShowOriginals } from '../../libs/prefs';
import { isEntitledStatus } from '../../libs/subscription/purchase-options';
import { useKnownSubscription } from '../../libs/subscription/store';
import { useSubscriptionProbe } from '../../libs/subscription/sync';

export default function SettingsScreen() {
  const t = useT();
  const insets = useSafeAreaInsets();
  const { themeId } = useTheme();
  const { preference } = useI18n();
  const [showOriginals, setShowOriginals] = useShowOriginals();
  const [capybaraIndex] = useCapybaraIndex();

  // Always present: this screen only exists behind the signed-in guard, and the
  // session is read synchronously from MMKV. No loading state to get wrong.
  const account = useSession();
  const version = Constants.expoConfig?.version;

  // 幫忙付水費 only exists where the server says it does: the row stays hidden
  // until `GET /v1/subscription` has answered for this account, and for good
  // if the instance 404'd. An instance that sells nothing shows no storefront.
  useSubscriptionProbe(account?.userId ?? null);
  const subscription = useKnownSubscription(account?.userId ?? null);

  return (
    <ScrollView
      contentInsetAdjustmentBehavior="automatic"
      contentContainerStyle={[
        styles.content,
        { paddingBottom: tabBarBottomPad(insets) + Spacing.xl },
      ]}
      showsVerticalScrollIndicator={false}>
      {/* A guest has no handle, so there is no identity card to draw. An
          invitation is the honest thing in its place — and the only screen
          where explaining guest mode is worth the space. */}
      {account ? (
        <SettingsProfileCard handle={account.handle} subtitle={t('settings.handle.help')} />
      ) : (
        <ThemedSurface variant="card" padded style={styles.guest}>
          <ThemedText variant="titleMedium">{t('auth.guest.settings')}</ThemedText>
          <ThemedText variant="bodySmall" tone="secondary">
            {t('auth.needAccount.body')}
          </ThemedText>
          <ThemedButton
            label={t('auth.guest.signIn')}
            onPress={() => router.push('/sign-in')}
            fullWidth
          />
        </ThemedSurface>
      )}

      <SettingsSection title={t('settings.appearance')}>
        <SettingsRow
          icon="color-palette-outline"
          label={t('settings.appearance')}
          description={t('settings.appearance.subtitle')}
          value={t(`settings.theme.${themeId}`)}
          onPress={() => router.push('/settings/appearance')}
        />
        <SettingsRow
          icon="language-outline"
          label={t('settings.language')}
          description={t('settings.language.subtitle')}
          value={t(`settings.language.${preference}`)}
          onPress={() => router.push('/settings/language')}
        />
      </SettingsSection>

      <SettingsSection title={t('settings.reading')}>
        <SettingsSwitchRow
          icon="reader-outline"
          label={t('settings.showOriginals')}
          description={t('settings.showOriginals.help')}
          value={showOriginals}
          onValueChange={setShowOriginals}
        />
        <SettingsRow
          icon="planet-outline"
          label={t('settings.sources')}
          description={t('settings.sources.help')}
          onPress={() => router.push('/settings/fediverse')}
        />
      </SettingsSection>

      <SettingsSection title={t('settings.grind')}>
        <SettingsRow
          icon="water-outline"
          label={t('settings.capybara')}
          description={t('settings.capybara.subtitle')}
          value={t('settings.capybara.interval', { minutes: capybaraIndex })}
          onPress={() => router.push('/settings/capybara')}
        />
      </SettingsSection>

      <SettingsSection title={t('violent.title')}>
        <SettingsRow
          icon="flame-outline"
          label={t('violent.title')}
          description={t('violent.subtitle')}
          value={t('violent.future')}
          onPress={() => router.push('/settings/violent')}
          hidden={!account}
        />
      </SettingsSection>

      <SettingsSection title={t('subscription.title')}>
        <SettingsRow
          icon="heart-outline"
          label={t('subscription.title')}
          description={t('subscription.subtitle')}
          value={
            subscription.kind === 'known' && isEntitledStatus(subscription.state.status)
              ? t('subscription.row.subscribed')
              : undefined
          }
          onPress={() => router.push('/settings/subscription')}
          hidden={!account || subscription.kind !== 'known'}
        />
      </SettingsSection>

      <SettingsSection title={t('settings.account')}>
        <SettingsRow
          icon="document-text-outline"
          label={t('myPosts.title')}
          description={t('myPosts.subtitle')}
          onPress={() => router.push('/settings/my-posts')}
          hidden={!account}
        />
        <SettingsRow
          icon="key-outline"
          label={t('settings.security')}
          description={
            account && account.authMethods.length <= 1
              ? t('settings.security.onlyOne')
              : t('settings.security.subtitle')
          }
          value={String(account?.authMethods.length ?? 0)}
          onPress={() => router.push('/settings/security')}
          hidden={!account}
        />
        <SettingsRow
          icon="link-outline"
          label={t('links.title')}
          description={t('links.subtitle')}
          onPress={() => router.push('/settings/linked-accounts')}
          hidden={!account}
        />
        {/* Only rendered when the instance actually federates — the server
            returns null otherwise, and inventing an address nobody can reach
            would be worse than saying nothing. */}
        {account?.fediverseHandle ? (
          <SettingsRow
            icon="planet-outline"
            label={t('settings.fediverse')}
            description={t('settings.fediverse.help')}
            value={account.fediverseHandle}
            trailing="none"
          />
        ) : null}
      </SettingsSection>

      <SettingsSection title={t('blocks.title')}>
        <SettingsRow
          icon="person-remove-outline"
          label={t('blocks.title')}
          onPress={() => router.push('/settings/blocks')}
          hidden={!account}
        />
      </SettingsSection>

      {/* Local-only: a guest has cups, so a guest has avoids and a reset too. */}
      <SettingsSection title={t('settings.algorithm')}>
        <SettingsRow
          icon="remove-circle-outline"
          label={t('settings.avoids')}
          description={t('settings.avoids.help')}
          onPress={() => router.push('/settings/avoids')}
        />
        <SettingsRow
          icon="refresh-outline"
          label={t('settings.resetAlgorithm')}
          description={t('settings.resetAlgorithm.help')}
          onPress={() => router.push('/settings/storage')}
        />
        <SettingsRow
          icon="cafe-outline"
          label={t('server.title')}
          description={t('server.row')}
          onPress={() => router.push('/settings/server')}
        />
      </SettingsSection>

      {/* OS alerts are signed-in only (§15.3); a guest's inbox needs no settings. */}
      <SettingsSection title={t('push.settings.title')}>
        <SettingsRow
          icon="notifications-outline"
          label={t('push.settings.title')}
          description={t('push.settings.subtitle')}
          onPress={() => router.push('/settings/notifications')}
          hidden={!account}
        />
      </SettingsSection>

      <SettingsSection title={t('settings.storage')}>
        <SettingsRow
          icon="server-outline"
          label={t('settings.storage')}
          description={t('settings.storage.subtitle')}
          onPress={() => router.push('/settings/storage')}
        />
      </SettingsSection>

      <SettingsSection title={t('settings.about')}>
        <SettingsRow
          icon="information-circle-outline"
          label={t('settings.about')}
          description={t('settings.slogan')}
          onPress={() => router.push('/settings/about')}
        />
      </SettingsSection>

      {/* Brand name is not translated (rule 11). The version comes from the
          build rather than a literal, so it cannot drift out of date. */}
      <View style={styles.appInfo}>
        <ThemedText variant="titleSmall" tone="tertiary">
          xrend
        </ThemedText>
        {version ? (
          <ThemedText variant="captionSmall" tone="tertiary">
            {version}
          </ThemedText>
        ) : null}
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: {
    gap: Spacing.lg,
    padding: Spacing.screenPadding,
  },
  appInfo: {
    alignItems: 'center',
    gap: Spacing.xxs,
    paddingTop: Spacing.xs,
  },
  guest: {
    gap: Spacing.sm,
  },
});

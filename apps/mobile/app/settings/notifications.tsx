// Settings → 資訊提醒: the OS side of info alerts (§15.3).
//
// Three things, all local: what the OS currently allows, quiet hours, and an
// honest paragraph about what "best effort" means. Which toppings alert is not
// here — it lives on the topping, next to the bell it depends on.
//
// Quiet hours are keyed by this profile and never leave the phone. The server
// wakes on its own two fixed windows; whether a wake becomes something you see
// is decided here, on this phone's clock.

import { Ionicons } from '@expo/vector-icons';
import { Stack } from 'expo-router';
import { useMemo } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { useMMKVString } from 'react-native-mmkv';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  SettingsRow,
  SettingsSection,
  SettingsSwitchRow,
} from '../../components/settings/SettingsList';
import { ThemedButton, ThemedIconButton, ThemedSurface, ThemedText } from '../../components/themed';
import { Spacing, bottomPad } from '../../constants/DesignSystem';
import { accountProfileKey } from '../../libs/algorithm/profile';
import { useSession } from '../../libs/auth/use-session';
import { useT, type TranslationKey } from '../../libs/i18n';
import { openOsNotificationSettings, usePushUiState } from '../../libs/push/native';
import { stepHour, type QuietHours } from '../../libs/push/quiet-hours';
import { quietHoursKey, readQuietHoursSync, writeQuietHoursSync } from '../../libs/push/store';
import { prefs } from '../../libs/storage';

const PERMISSION_LABEL: Record<'granted' | 'denied' | 'undetermined', TranslationKey> = {
  granted: 'push.settings.permission.granted',
  denied: 'push.settings.permission.denied',
  undetermined: 'push.settings.permission.undetermined',
};

export default function NotificationSettingsScreen() {
  const t = useT();
  const insets = useSafeAreaInsets();
  const session = useSession();
  const push = usePushUiState();

  return (
    <>
      <Stack.Screen options={{ title: t('push.settings.title'), headerBackTitle: t('common.back') }} />
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={[
          styles.content,
          { paddingBottom: bottomPad(insets) + Spacing.xl },
        ]}
        showsVerticalScrollIndicator={false}>
        {!session ? (
          <ThemedText variant="bodyMedium" tone="secondary" style={styles.note}>
            {t('push.settings.guest')}
          </ThemedText>
        ) : push.absent ? (
          <ThemedText variant="bodyMedium" tone="secondary" style={styles.note}>
            {t('push.settings.absent')}
          </ThemedText>
        ) : (
          <>
            <ThemedText variant="bodyMedium" tone="secondary" style={styles.note}>
              {t('push.settings.howTo')}
            </ThemedText>

            <SettingsSection title={t('push.settings.permission')}>
              <SettingsRow
                icon="notifications-outline"
                label={t('push.settings.permission')}
                description={
                  push.permission === 'denied'
                    ? t('push.settings.permission.deniedHelp')
                    : undefined
                }
                value={t(PERMISSION_LABEL[push.permission])}
                trailing="none"
              />
            </SettingsSection>
            {push.permission === 'denied' ? (
              <ThemedButton
                label={t('push.openSettings')}
                onPress={openOsNotificationSettings}
                variant="secondary"
                fullWidth
              />
            ) : null}

            <QuietHoursSection profileKey={accountProfileKey(session.userId)} />
          </>
        )}

        <ThemedSurface variant="sunken" padded style={styles.limits}>
          <ThemedText variant="titleSmall">{t('push.settings.limits.title')}</ThemedText>
          <ThemedText variant="bodySmall" tone="secondary">
            {t('push.settings.limits')}
          </ThemedText>
        </ThemedSurface>
      </ScrollView>
    </>
  );
}

/**
 * Its own component so the MMKV subscription — and the re-render when an hour
 * steps — stays here rather than at the screen root (rule 9).
 */
function QuietHoursSection({ profileKey }: { profileKey: string }) {
  const t = useT();
  // Subscribed for reactivity; parsed through the store so the default and the
  // schema live in one place.
  const [raw] = useMMKVString(quietHoursKey(profileKey), prefs);
  const quiet = useMemo(() => readQuietHoursSync(prefs, profileKey), [raw, profileKey]);

  const save = (next: QuietHours) => writeQuietHoursSync(prefs, profileKey, next);

  return (
    <SettingsSection title={t('push.settings.quiet')}>
      <SettingsSwitchRow
        icon="moon-outline"
        label={t('push.settings.quiet')}
        description={t('push.settings.quiet.help')}
        value={quiet.enabled}
        onValueChange={(enabled) => save({ ...quiet, enabled })}
      />
      <HourStepper
        hidden={!quiet.enabled}
        label={t('push.settings.quiet.start')}
        hour={quiet.startHour}
        onStep={(delta) => save({ ...quiet, startHour: stepHour(quiet.startHour, delta) })}
      />
      <HourStepper
        hidden={!quiet.enabled}
        label={t('push.settings.quiet.end')}
        hour={quiet.endHour}
        onStep={(delta) => save({ ...quiet, endHour: stepHour(quiet.endHour, delta) })}
      />
      <SettingsRow
        hidden={!quiet.enabled || quiet.startHour !== quiet.endHour}
        icon="information-circle-outline"
        label={t('push.settings.quiet.empty')}
        trailing="none"
      />
    </SettingsSection>
  );
}

function HourStepper({
  label,
  hour,
  onStep,
}: {
  label: string;
  hour: number;
  onStep: (delta: 1 | -1) => void;
  /** Read by `SettingsSection` to drop the row and its separator. */
  hidden?: boolean;
}) {
  const t = useT();
  const time = t('push.settings.quiet.hour', { hour: String(hour).padStart(2, '0') });
  return (
    <SettingsRow
      icon="time-outline"
      label={label}
      trailing="none"
      right={
        <View style={styles.stepper}>
          <ThemedIconButton
            accessibilityLabel={t('push.settings.quiet.earlier', { label })}
            icon={(color, size) => <Ionicons name="remove" size={size} color={color} />}
            onPress={() => onStep(-1)}
          />
          <ThemedText variant="titleMedium" style={styles.hour}>
            {time}
          </ThemedText>
          <ThemedIconButton
            accessibilityLabel={t('push.settings.quiet.later', { label })}
            icon={(color, size) => <Ionicons name="add" size={size} color={color} />}
            onPress={() => onStep(1)}
          />
        </View>
      }
    />
  );
}

const styles = StyleSheet.create({
  content: {
    gap: Spacing.lg,
    padding: Spacing.screenPadding,
  },
  note: {
    paddingHorizontal: Spacing.xs,
  },
  limits: {
    gap: Spacing.xs,
  },
  stepper: {
    alignItems: 'center',
    flexDirection: 'row',
    gap: Spacing.xs,
  },
  hour: {
    fontVariant: ['tabular-nums'],
    textAlign: 'center',
  },
});

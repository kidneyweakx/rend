// 「也跳系統通知」 — one topping's OS alert, under its 加入資訊提醒 bell.
//
// Only drawn when it can mean something: signed in (§15.3.1, a guest keeps the
// Info Inbox and nothing else), the instance has not 404'd `/v1/push`, and the
// bell for this topping is already on (the alert is about inbox items, so it
// rides on the inbox subscription).
//
// Turning it on is the one moment the OS is asked for permission. A refusal
// does not turn the switch back off: §7.5 stores the intent, and the line under
// the switch says plainly that, without permission, these only go to the inbox.

import { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { ThemedButton } from '../themed';
import { SettingsSwitchRow } from '../settings/SettingsList';
import { Spacing } from '../../constants/DesignSystem';
import { useSession } from '../../libs/auth/use-session';
import { useT } from '../../libs/i18n';
import {
  enableOsAlertPermission,
  openOsNotificationSettings,
  usePushUiState,
} from '../../libs/push/native';

export function OsAlertSwitch({
  on,
  onChange,
}: {
  on: boolean;
  /** Writes the §7.5 intent. The push layer reconciles the server from there. */
  onChange: (enabled: boolean) => Promise<unknown>;
}) {
  const t = useT();
  const session = useSession();
  const push = usePushUiState();
  const [busy, setBusy] = useState(false);

  if (!session || push.absent) return null;

  const denied = push.permission === 'denied';

  return (
    <View style={styles.root}>
      <SettingsSwitchRow
        icon="phone-portrait-outline"
        label={t('push.topping.osAlert')}
        description={
          on && denied ? t('push.topping.osAlert.denied') : t('push.topping.osAlert.help')
        }
        disabled={busy}
        value={on}
        onValueChange={(next) => {
          setBusy(true);
          void (async () => {
            try {
              // Permission first, so the prompt appears as a direct answer to
              // the tap — and only if the OS has never been asked.
              if (next) await enableOsAlertPermission();
              await onChange(next);
            } catch {
              // The switch re-reads SQLite; a failed write shows as unchanged.
            } finally {
              setBusy(false);
            }
          })();
        }}
      />
      {on && denied ? (
        <ThemedButton
          label={t('push.openSettings')}
          onPress={openOsNotificationSettings}
          size="sm"
          variant="ghost"
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    gap: Spacing.xs,
  },
});

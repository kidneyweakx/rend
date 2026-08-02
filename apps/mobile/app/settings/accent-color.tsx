import { useEffect, useState } from 'react';
import {
  Pressable,
  ScrollView,
  StyleSheet,
  TextInput,
  View,
} from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { Stack, router } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { SettingsSection } from '../../components/settings/SettingsList';
import { ThemedButton, ThemedText, readableTextOn } from '../../components/themed';
import {
  IconSize,
  Radius,
  Size,
  Spacing,
  Typography,
  bottomPad,
} from '../../constants/DesignSystem';
import { parseHex, toHex } from '../../constants/color';
import { ACCENT_PRESETS, useTheme } from '../../context/ThemeContext';
import { useT } from '../../libs/i18n';
import { hapticsBridge } from '../../modules/haptics/hapticsBridge';

export default function AccentColorScreen() {
  const t = useT();
  const insets = useSafeAreaInsets();
  const {
    theme,
    themeId,
    themes,
    customAccent,
    recentAccents,
    setCustomAccent,
  } = useTheme();
  const committedAccent = (
    customAccent ?? themes[themeId].accent
  ).toUpperCase();
  const [pendingInput, setPendingInput] = useState(committedAccent);
  const parsedPending = parseHex(pendingInput);
  const pendingAccent = parsedPending ? toHex(parsedPending) : null;
  const dirty = pendingAccent !== null && pendingAccent !== committedAccent;

  useEffect(() => {
    setPendingInput(committedAccent);
  }, [committedAccent]);

  const selectAccent = (hex: string) => {
    hapticsBridge.selection();
    setPendingInput(hex.toUpperCase());
  };

  return (
    <>
      <Stack.Screen options={{ title: t('settings.accentColor') }} />
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={[
          styles.content,
          { paddingBottom: bottomPad(insets) + Spacing.xl },
        ]}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}>
        <ThemedText variant="bodyMedium" tone="secondary">
          {t('settings.accentColor.subtitle')}
        </ThemedText>

        <SettingsSection title={t('settings.accentColor.presets')}>
          <View style={styles.presetGrid}>
            {ACCENT_PRESETS.map((hex) => (
              <AccentSwatch
                key={hex}
                hex={hex}
                selected={pendingAccent === hex.toUpperCase()}
                onPress={() => selectAccent(hex)}
              />
            ))}
          </View>
        </SettingsSection>

        {recentAccents.length > 0 ? (
          <SettingsSection title={t('settings.accentColor.recent')}>
            <View style={styles.recentRow}>
              {recentAccents.map((hex) => (
                <AccentSwatch
                  compact
                  key={hex}
                  hex={hex}
                  selected={pendingAccent === hex.toUpperCase()}
                  onPress={() => selectAccent(hex)}
                />
              ))}
            </View>
          </SettingsSection>
        ) : null}

        <SettingsSection title={t('settings.accentColor.custom')}>
          <View style={styles.inputGroup}>
            <View
              style={[
                styles.inputShell,
                {
                  backgroundColor: theme.background.tertiary,
                  borderColor: pendingAccent
                    ? theme.glassBorder
                    : theme.status.error,
                },
              ]}>
              <View
                style={[
                  styles.inputSwatch,
                  {
                    backgroundColor: pendingAccent ?? theme.background.secondary,
                    borderColor: theme.glassBorder,
                  },
                ]}
              />
              <TextInput
                accessibilityLabel={t('settings.accentColor.custom')}
                autoCapitalize="characters"
                autoCorrect={false}
                maxLength={7}
                onChangeText={setPendingInput}
                onEndEditing={() => {
                  if (pendingAccent) setPendingInput(pendingAccent);
                }}
                placeholder={t('settings.accentColor.custom')}
                placeholderTextColor={theme.text.tertiary}
                selectionColor={theme.accent}
                style={[
                  styles.input,
                  { color: theme.text.primary },
                ]}
                value={pendingInput}
              />
            </View>
            {!pendingAccent ? (
              <ThemedText variant="caption" tone="error" selectable>
                {t('settings.accentColor.invalid')}
              </ThemedText>
            ) : null}
          </View>
        </SettingsSection>

        <View style={styles.actions}>
          <View style={styles.actionSlot}>
            <ThemedButton
              label={t('settings.accentColor.reset')}
              variant="secondary"
              disabled={!customAccent}
              fullWidth
              haptic="warning"
              onPress={() => {
                setCustomAccent(null);
                router.back();
              }}
            />
          </View>
          <View style={styles.actionSlot}>
            <ThemedButton
              accent={pendingAccent ?? theme.accent}
              label={t('common.apply')}
              disabled={!dirty}
              fullWidth
              haptic="success"
              onPress={() => {
                if (!pendingAccent) return;
                setCustomAccent(pendingAccent);
                router.back();
              }}
            />
          </View>
        </View>
      </ScrollView>
    </>
  );
}

function AccentSwatch({
  hex,
  selected,
  compact = false,
  onPress,
}: {
  hex: string;
  selected: boolean;
  compact?: boolean;
  onPress: () => void;
}) {
  const { theme } = useTheme();

  return (
    <Pressable
      accessibilityLabel={hex}
      accessibilityRole="button"
      accessibilityState={{ selected }}
      onPress={onPress}
      style={({ pressed }) => [
        compact ? styles.compactSwatch : styles.presetSwatch,
        {
          backgroundColor: hex,
          borderColor: selected ? theme.text.primary : theme.glassBorder,
          opacity: pressed ? 0.78 : 1,
        },
      ]}>
      {selected ? (
        <Ionicons
          name="checkmark"
          size={IconSize.sm}
          color={readableTextOn(hex)}
        />
      ) : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  content: {
    gap: Spacing.lg,
    padding: Spacing.screenPadding,
  },
  presetGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    gap: Spacing.sm,
    padding: Spacing.md,
  },
  presetSwatch: {
    flexBasis: '20%',
    flexGrow: 1,
    minWidth: Size.recommendedTouchTarget,
    height: Size.recommendedTouchTarget + Spacing.xs,
    borderRadius: Radius.md,
    borderWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  recentRow: {
    minHeight: Size.minTouchTarget + Spacing.md,
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Spacing.sm,
    padding: Spacing.sm,
  },
  compactSwatch: {
    width: Size.recommendedTouchTarget,
    height: Size.recommendedTouchTarget,
    borderRadius: Radius.full,
    borderWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  inputGroup: {
    gap: Spacing.xs,
    padding: Spacing.md,
  },
  inputShell: {
    minHeight: Size.recommendedTouchTarget,
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.sm,
    paddingHorizontal: Spacing.md,
    borderRadius: Radius.md,
    borderWidth: 1,
  },
  inputSwatch: {
    width: IconSize.md,
    height: IconSize.md,
    borderRadius: Radius.full,
    borderWidth: 1,
  },
  input: {
    ...Typography.bodyMedium,
    flex: 1,
    minHeight: Size.minTouchTarget,
    paddingVertical: 0,
  },
  actions: {
    flexDirection: 'row',
    gap: Spacing.sm,
  },
  actionSlot: {
    flex: 1,
  },
});

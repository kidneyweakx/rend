import { Pressable, ScrollView, StyleSheet, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { router, Stack } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  SettingsRow,
  SettingsSection,
  SettingsSwitchRow,
} from '../../components/settings/SettingsList';
import {
  readableTextOn,
  ThemedButton,
  ThemedSurface,
  ThemedText,
} from '../../components/themed';
import {
  IconSize,
  Radius,
  Size,
  Spacing,
  bottomPad,
} from '../../constants/DesignSystem';
import {
  THEME_IDS,
  useTheme,
  type ThemeId,
  type ThemeMode,
  type TintIntensity,
} from '../../context/ThemeContext';
import { useT } from '../../libs/i18n';
import { hapticsBridge } from '../../modules/haptics/hapticsBridge';

const MODES: ThemeMode[] = ['light', 'dark', 'auto'];
const TINTS: TintIntensity[] = ['subtle', 'balanced', 'vivid'];

export default function AppearanceScreen() {
  const t = useT();
  const insets = useSafeAreaInsets();
  const {
    theme,
    themeId,
    themeMode,
    tintIntensity,
    increaseContrast,
    customAccent,
    themes,
    setTheme,
    setThemeMode,
    setTintIntensity,
    setIncreaseContrast,
  } = useTheme();
  const activeAccent = (customAccent ?? themes[themeId].accent).toUpperCase();

  return (
    <>
      <Stack.Screen options={{ title: t('settings.appearance') }} />
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={[
          styles.content,
          { paddingBottom: bottomPad(insets) + Spacing.xl },
        ]}
        showsVerticalScrollIndicator={false}>
        <ThemedSurface variant="card" padded style={styles.previewCard}>
          <View style={styles.previewHeading}>
            <View
              style={[
                styles.previewIcon,
                { backgroundColor: theme.accent },
              ]}>
              <Ionicons
                name="sparkles"
                size={IconSize.md}
                color={readableTextOn(theme.accent)}
              />
            </View>
            <View style={styles.previewCopy}>
              <ThemedText variant="titleLarge">
                {t('settings.preview.title')}
              </ThemedText>
              <ThemedText variant="bodySmall" tone="secondary">
                {t('settings.appearance.subtitle')}
              </ThemedText>
            </View>
          </View>
          <ThemedSurface variant="sunken" padded style={styles.previewPost}>
            <ThemedText variant="bodyMedium" style={styles.previewBody}>
              {t('settings.preview.body')}
            </ThemedText>
            <View
              style={[
                styles.previewMark,
                { backgroundColor: theme.accent },
              ]}>
              <Ionicons
                name="checkmark"
                size={IconSize.sm}
                color={readableTextOn(theme.accent)}
              />
            </View>
          </ThemedSurface>
        </ThemedSurface>

        <SettingsSection title={t('settings.theme')}>
          <View style={styles.themeGrid}>
            {THEME_IDS.map((id) => (
              <ThemeOption
                key={id}
                id={id}
                selected={id === themeId}
                label={t(`settings.theme.${id}`)}
                onPress={() => setTheme(id)}
              />
            ))}
          </View>
        </SettingsSection>

        <SettingsSection title={t('settings.mode')}>
          <ChoiceGroup
            choices={MODES.map((mode) => ({
              id: mode,
              label: t(`settings.mode.${mode}`),
            }))}
            selected={themeMode}
            onSelect={setThemeMode}
          />
        </SettingsSection>

        <SettingsSection title={t('settings.accentColor')}>
          <SettingsRow
            icon="color-fill-outline"
            label={t('settings.accentColor')}
            description={t('settings.accentColor.subtitle')}
            value={activeAccent}
            right={
              <View
                style={[
                  styles.accentSwatch,
                  {
                    backgroundColor: theme.accent,
                    borderColor: theme.glassBorder,
                  },
                ]}
              />
            }
            onPress={() => router.push('/settings/accent-color')}
          />
        </SettingsSection>

        <SettingsSection title={t('settings.tint')}>
          <ChoiceGroup
            choices={TINTS.map((tint) => ({
              id: tint,
              label: t(`settings.tint.${tint}`),
            }))}
            selected={tintIntensity}
            onSelect={setTintIntensity}
          />
        </SettingsSection>

        <SettingsSection title={t('settings.contrast')}>
          <SettingsSwitchRow
            icon="contrast-outline"
            label={t('settings.contrast')}
            description={t('settings.contrast.help')}
            value={increaseContrast}
            onValueChange={setIncreaseContrast}
          />
        </SettingsSection>
      </ScrollView>
    </>
  );
}

function ThemeOption({
  id,
  label,
  selected,
  onPress,
}: {
  id: ThemeId;
  label: string;
  selected: boolean;
  onPress: () => void;
}) {
  const { isDark, theme, themes } = useTheme();
  const spec = themes[id];
  const palette = isDark ? spec.dark : spec.light;

  return (
    <Pressable
      accessibilityLabel={label}
      accessibilityRole="button"
      accessibilityState={{ selected }}
      onPress={() => {
        hapticsBridge.selection();
        onPress();
      }}
      style={({ pressed }) => [
        styles.themeOption,
        {
          backgroundColor: palette.background.secondary,
          borderColor: selected ? theme.accent : theme.glassBorder,
          opacity: pressed ? 0.82 : 1,
        },
      ]}>
      <View style={styles.themeSwatches}>
        <View
          style={[
            styles.themeSwatch,
            { backgroundColor: spec.accent },
          ]}
        />
        <View
          style={[
            styles.themeSwatch,
            { backgroundColor: palette.background.tertiary },
          ]}
        />
      </View>
      <View style={styles.themeOptionFooter}>
        <ThemedText
          variant="bodySmall"
          style={{ color: palette.text.primary }}
          numberOfLines={1}>
          {label}
        </ThemedText>
        {selected ? (
          <View
            style={[
              styles.themeCheck,
              { backgroundColor: spec.accent },
            ]}>
            <Ionicons
              name="checkmark"
              size={IconSize.sm}
              color={readableTextOn(spec.accent)}
            />
          </View>
        ) : null}
      </View>
    </Pressable>
  );
}

function ChoiceGroup<T extends string>({
  choices,
  selected,
  onSelect,
}: {
  choices: { id: T; label: string }[];
  selected: T;
  onSelect: (choice: T) => void;
}) {
  return (
    <View style={styles.choiceGroup}>
      {choices.map((choice) => (
        <View key={choice.id} style={styles.choiceSlot}>
          <ThemedButton
            label={choice.label}
            variant={choice.id === selected ? 'primary' : 'secondary'}
            fullWidth
            haptic="selection"
            onPress={() => onSelect(choice.id)}
          />
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  content: {
    gap: Spacing.lg,
    padding: Spacing.screenPadding,
  },
  previewCard: {
    gap: Spacing.md,
  },
  previewHeading: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.sm,
  },
  previewIcon: {
    width: Size.recommendedTouchTarget,
    height: Size.recommendedTouchTarget,
    borderRadius: Radius.chip,
    alignItems: 'center',
    justifyContent: 'center',
  },
  previewCopy: {
    flex: 1,
    gap: Spacing.xxs,
  },
  previewPost: {
    minHeight: Size.minTouchTarget * 2,
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.sm,
  },
  previewBody: {
    flex: 1,
  },
  previewMark: {
    width: Size.minTouchTarget,
    height: Size.minTouchTarget,
    borderRadius: Radius.full,
    alignItems: 'center',
    justifyContent: 'center',
  },
  themeGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Spacing.sm,
    padding: Spacing.sm,
  },
  themeOption: {
    flexGrow: 1,
    flexBasis: '44%',
    minHeight: Size.minTouchTarget * 2,
    justifyContent: 'space-between',
    gap: Spacing.md,
    padding: Spacing.sm,
    borderRadius: Radius.md,
    borderWidth: 1,
  },
  themeSwatches: {
    flexDirection: 'row',
    gap: Spacing.xs,
  },
  themeSwatch: {
    width: Size.minTouchTarget,
    height: Spacing.sm,
    borderRadius: Radius.full,
  },
  themeOptionFooter: {
    minHeight: Size.minTouchTarget,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.xs,
  },
  themeCheck: {
    width: Size.minTouchTarget,
    height: Size.minTouchTarget,
    borderRadius: Radius.full,
    alignItems: 'center',
    justifyContent: 'center',
  },
  choiceGroup: {
    flexDirection: 'row',
    gap: Spacing.xs,
    padding: Spacing.sm,
  },
  choiceSlot: {
    flex: 1,
  },
  accentSwatch: {
    width: IconSize.lg,
    height: IconSize.lg,
    borderRadius: Radius.full,
    borderWidth: 1,
  },
});

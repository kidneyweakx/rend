import { useEffect, useState } from 'react';
import { Modal, StyleSheet, useWindowDimensions, View } from 'react-native';
import { Spacing } from '../../constants/DesignSystem';
import { useTheme } from '../../context/ThemeContext';
import { useT } from '../../libs/i18n';
import { ThemedButton, ThemedText } from '../themed';
import { Capybara } from './Capybara';

interface CapybaraLockProps {
  /** Epoch ms when the button starts working. */
  unlockAt: number;
  onDismiss: () => void;
}

/**
 * 防捲機制: you scrolled past your 水豚指數, so the feed is replaced by a capybara
 * for a minute.
 *
 * A `Modal` rather than an overlay inside the screen, because the floating tab
 * bar is drawn by the navigator above every screen — an absolutely positioned
 * View here would leave 「找找看」 one tap away, and a lock you can walk around
 * in one tap is a suggestion, not a lock.
 */
export function CapybaraLock({ unlockAt, onDismiss }: CapybaraLockProps) {
  const t = useT();
  const { theme } = useTheme();
  const { width } = useWindowDimensions();
  const remaining = useHoldCountdown(unlockAt);
  const dismissible = remaining === 0;

  return (
    <Modal
      visible
      animationType="fade"
      presentationStyle="fullScreen"
      statusBarTranslucent
      // Android's back button, while the hold is running, is one of the ways
      // out this screen is not supposed to have.
      onRequestClose={() => {
        if (dismissible) onDismiss();
      }}>
      <View style={[styles.container, { backgroundColor: theme.background.primary }]}>
        <Capybara width={Math.min(width - Spacing.screenPadding * 4, 280)} />

        <View style={styles.copy}>
          <ThemedText variant="headlineMedium" style={styles.centered}>
            {t('grind.title')}
          </ThemedText>
          <ThemedText variant="bodyMedium" tone="secondary" style={styles.centered}>
            {t('grind.body')}
          </ThemedText>
        </View>

        <ThemedButton
          label={dismissible ? t('grind.dismiss') : t('grind.wait', { seconds: remaining })}
          onPress={onDismiss}
          disabled={!dismissible}
          size="lg"
          variant="secondary"
          haptic="success"
        />
      </View>
    </Modal>
  );
}

/**
 * Seconds left on the hold, ticking down to 0.
 *
 * Lives here rather than in `useGrindLock` on purpose (rule 9): a countdown has
 * to re-render, and the smallest thing that can own it is the screen showing
 * it. The feed underneath re-renders exactly twice — once when the lock goes
 * up, once when it comes down.
 *
 * Polled at half a second so the number on screen is never a full second stale.
 */
function useHoldCountdown(unlockAt: number): number {
  const [seconds, setSeconds] = useState(() => secondsUntil(unlockAt));

  useEffect(() => {
    setSeconds(secondsUntil(unlockAt));

    const timer = setInterval(() => {
      const left = secondsUntil(unlockAt);
      setSeconds(left);
      if (left === 0) clearInterval(timer);
    }, 500);

    return () => clearInterval(timer);
  }, [unlockAt]);

  return seconds;
}

function secondsUntil(at: number): number {
  return Math.max(0, Math.ceil((at - Date.now()) / 1000));
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: Spacing.xl,
    padding: Spacing.screenPadding,
  },
  copy: {
    gap: Spacing.xs,
    maxWidth: 320,
  },
  centered: {
    textAlign: 'center',
  },
});

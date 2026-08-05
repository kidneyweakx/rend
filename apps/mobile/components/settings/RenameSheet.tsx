import { useState } from 'react';
import { KeyboardAvoidingView, Modal, Platform, Pressable, StyleSheet, View } from 'react-native';
import { Radius, Size, Spacing } from '../../constants/DesignSystem';
import { useTheme } from '../../context/ThemeContext';
import { useT } from '../../libs/i18n';
import { ThemedButton, ThemedInput, ThemedText } from '../themed';

/**
 * A sheet that renames one thing.
 *
 * Mount it when there is something to rename and unmount it when there is not —
 * the field seeds itself from `initialValue` on mount, so there is no effect
 * syncing a prop into state and no chance of opening on the previous row's name.
 *
 * Blank is a legitimate answer: it clears the name rather than saving an empty
 * one, which is why Save is never disabled for an empty field.
 */
export function RenameSheet({
  title,
  help,
  initialValue,
  placeholder,
  maxLength,
  busy = false,
  error,
  onCancel,
  onSave,
}: {
  title: string;
  help?: string;
  initialValue: string;
  placeholder?: string;
  maxLength: number;
  busy?: boolean;
  error?: string;
  onCancel: () => void;
  /** Already trimmed; empty string means "no name". */
  onSave: (value: string) => void;
}) {
  const t = useT();
  const { theme } = useTheme();
  const [value, setValue] = useState(initialValue);

  const save = () => {
    if (busy) return;
    onSave(value.trim());
  };

  // Closing mid-save would let a failed request pull the sheet back open on top
  // of whatever the person moved on to. The spinner on Save says to wait.
  const cancel = () => {
    if (!busy) onCancel();
  };

  return (
    <Modal visible transparent animationType="fade" onRequestClose={cancel}>
      <KeyboardAvoidingView
        style={styles.fill}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <Pressable style={styles.backdrop} onPress={cancel} accessibilityRole="button">
          {/* Stops a tap inside the sheet — including on the field — from closing it. */}
          <Pressable
            style={[styles.sheet, { backgroundColor: theme.background.secondary }]}
            onPress={() => undefined}>
            <ThemedText variant="titleMedium">{title}</ThemedText>
            {help ? (
              <ThemedText variant="captionSmall" tone="tertiary">
                {help}
              </ThemedText>
            ) : null}

            <ThemedInput
              autoFocus
              value={value}
              onChangeText={setValue}
              placeholder={placeholder}
              maxLength={maxLength}
              // Renaming usually means replacing, not appending.
              selectTextOnFocus
              autoCorrect={false}
              returnKeyType="done"
              onSubmitEditing={save}
              error={error}
            />

            <View style={styles.actions}>
              <View style={styles.action}>
                <ThemedButton
                  label={t('common.cancel')}
                  onPress={cancel}
                  variant="secondary"
                  disabled={busy}
                  fullWidth
                />
              </View>
              <View style={styles.action}>
                <ThemedButton label={t('common.save')} onPress={save} loading={busy} fullWidth />
              </View>
            </View>
          </Pressable>
        </Pressable>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  fill: {
    flex: 1,
  },
  backdrop: {
    flex: 1,
    justifyContent: 'flex-end',
    backgroundColor: 'rgba(0, 0, 0, 0.35)',
  },
  sheet: {
    gap: Spacing.sm,
    padding: Spacing.lg,
    paddingBottom: Spacing.xxl + Size.minBottomClearance,
    borderTopLeftRadius: Radius.sheet,
    borderTopRightRadius: Radius.sheet,
  },
  actions: {
    flexDirection: 'row',
    gap: Spacing.xs,
  },
  action: {
    flex: 1,
  },
});

import { Ionicons } from "@expo/vector-icons";
import { useEffect, useState } from "react";
import { KeyboardAvoidingView, Modal, Platform, Pressable, StyleSheet, View } from "react-native";
import { Radius, Spacing } from "../../constants/DesignSystem";
import { useTheme } from "../../context/ThemeContext";
import { useT } from "../../libs/i18n";
import { ThemedButton, ThemedInput, ThemedText } from "../themed";

export function CupNameSheet({
  initialValue,
  onCancel,
  onSubmit,
  title,
  visible,
}: {
  initialValue: string;
  onCancel: () => void;
  onSubmit: (name: string) => void;
  title?: string;
  visible: boolean;
}) {
  const { theme } = useTheme();
  const t = useT();
  const [name, setName] = useState(initialValue);
  const [error, setError] = useState<string | undefined>();

  useEffect(() => {
    if (visible) {
      setName(initialValue);
      setError(undefined);
    }
  }, [initialValue, visible]);

  const submit = () => {
    if (!name.trim()) {
      setError(t("cups.rename.invalid"));
      return;
    }
    onSubmit(name);
  };

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onCancel}>
      <KeyboardAvoidingView
        behavior={Platform.OS === "ios" ? "padding" : undefined}
        style={styles.overlay}
      >
        <Pressable style={styles.backdrop} onPress={onCancel} />
        <View style={[styles.sheet, { backgroundColor: theme.background.secondary }]}>
          <View style={styles.header}>
            <ThemedText variant="headlineMedium">{title ?? t("cups.rename")}</ThemedText>
            <Pressable
              accessibilityLabel={t("common.close")}
              accessibilityRole="button"
              onPress={onCancel}
              style={styles.close}
            >
              <Ionicons name="close" size={22} color={theme.text.secondary} />
            </Pressable>
          </View>
          <ThemedInput
            autoFocus
            error={error}
            label={title ?? t("cups.rename")}
            maxLength={24}
            onChangeText={(value) => {
              setName(value);
              setError(undefined);
            }}
            placeholder={t("cups.rename.placeholder")}
            value={name}
          />
          <ThemedButton label={t("common.save")} onPress={submit} fullWidth />
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    justifyContent: "flex-end",
  },
  backdrop: {
    ...StyleSheet.absoluteFill,
    backgroundColor: "rgba(0,0,0,0.35)",
  },
  sheet: {
    gap: Spacing.md,
    padding: Spacing.xl,
    borderTopLeftRadius: Radius.sheet,
    borderTopRightRadius: Radius.sheet,
  },
  header: {
    alignItems: "center",
    flexDirection: "row",
    justifyContent: "space-between",
  },
  close: {
    alignItems: "center",
    justifyContent: "center",
    minWidth: 48,
    minHeight: 48,
  },
});

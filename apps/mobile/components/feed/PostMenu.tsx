import { REPORT_REASONS, type Post, type ReportReason } from "@repo/core";
import { Ionicons } from "@expo/vector-icons";
import { useState } from "react";
import { Alert, Modal, Pressable, StyleSheet, View } from "react-native";
import { IconSize, Radius, Size, Spacing } from "../../constants/DesignSystem";
import { useTheme } from "../../context/ThemeContext";
import { blockAuthor, deletePost, reportPost } from "../../libs/api/xrend";
import { localProfileKey } from "../../libs/algorithm";
import { useCanWrite } from "../../libs/auth/use-can-write";
import { avoidAuthorSync, isDeviceFetchedPost } from "../../libs/fediverse";
import { prefs } from "../../libs/storage";
import { useT, type TranslationKey } from "../../libs/i18n";
import { hapticsBridge } from "../../modules/haptics/hapticsBridge";
import { ThemedButton, ThemedIconButton, ThemedText } from "../themed";

interface PostMenuProps {
  post: Post;
  /** True when the signed-in account wrote it — only then is deleting offered. */
  isMine: boolean;
  /** Called once the post should leave the list: deleted, reported away, or blocked. */
  onRemoved: (postId: string) => void;
  onAuthorBlocked?: (authorId: string) => void;
}

/**
 * The per-post overflow menu: report, block, and delete-your-own.
 *
 * App Review 1.2 wants reporting and blocking reachable from the content
 * itself, not buried in Settings — a moderation path nobody can find does not
 * count as having one.
 */
export function PostMenu({
  post,
  isMine,
  onRemoved,
  onAuthorBlocked,
}: PostMenuProps) {
  const t = useT();
  const { theme } = useTheme();
  const { requireAccount } = useCanWrite();
  const [open, setOpen] = useState(false);
  const [reporting, setReporting] = useState(false);
  const [busy, setBusy] = useState(false);
  // A post this phone fetched itself has no row on xrend's server: it cannot
  // be reported or deleted there, and a server block would not stop the phone
  // fetching the author again. Its menu offers the one thing that is true.
  const deviceFetched = isDeviceFetchedPost(post);

  const close = () => {
    setOpen(false);
    setReporting(false);
  };

  const submitReport = async (reason: ReportReason) => {
    if (busy) return;
    setBusy(true);
    try {
      const result = await reportPost(post.id, reason);
      close();
      // Says what actually happened. A post pulled immediately and one that
      // needs more reports are different outcomes, and telling someone their
      // report "worked" when it was the first of three would be a placebo.
      Alert.alert(
        t("report.done.title"),
        result.hidden ? t("report.done.hidden") : t("report.done.pending"),
      );
      if (result.hidden) onRemoved(post.id);
    } catch {
      Alert.alert(t("report.failed"));
    } finally {
      setBusy(false);
    }
  };

  const confirmBlock = () => {
    close();
    Alert.alert(
      t("block.confirm.title"),
      t("block.confirm.body", { handle: post.author.handle }),
      [
        { text: t("common.cancel"), style: "cancel" },
        {
          text: t("block.action"),
          style: "destructive",
          onPress: () => {
            void (async () => {
              try {
                await blockAuthor(post.author.id);
                if (onAuthorBlocked) onAuthorBlocked(post.author.id);
                else onRemoved(post.id);
              } catch {
                Alert.alert(t("block.failed"));
              }
            })();
          },
        },
      ],
    );
  };

  const confirmAvoidAuthor = () => {
    close();
    Alert.alert(
      t("post.device.avoidAuthor"),
      t("post.device.avoidAuthor.body", { handle: post.author.handle }),
      [
        { text: t("common.cancel"), style: "cancel" },
        {
          text: t("post.device.avoidAuthor"),
          style: "destructive",
          onPress: () => {
            avoidAuthorSync(prefs, localProfileKey(prefs), post.author.id);
            hapticsBridge.success();
            if (onAuthorBlocked) onAuthorBlocked(post.author.id);
            else onRemoved(post.id);
          },
        },
      ],
    );
  };

  const confirmDelete = () => {
    close();
    Alert.alert(t("post.deleteConfirm"), undefined, [
      { text: t("common.cancel"), style: "cancel" },
      {
        text: t("post.delete"),
        style: "destructive",
        onPress: () => {
          void (async () => {
            try {
              await deletePost(post.id);
              onRemoved(post.id);
            } catch {
              Alert.alert(t("error.unknown"));
            }
          })();
        },
      },
    ]);
  };

  return (
    <>
      <ThemedIconButton
        accessibilityLabel={t("post.menu")}
        size={32}
        onPress={() => {
          // Everything in this sheet writes — report, block, delete — so the
          // gate is on opening it rather than on each row inside. A device
          // post's only action is local, so a guest may use it.
          if (!deviceFetched && !requireAccount()) return;
          hapticsBridge.tap();
          setOpen(true);
        }}
        icon={(color) => (
          <Ionicons
            name="ellipsis-horizontal"
            size={IconSize.sm}
            color={color}
          />
        )}
      />

      <Modal
        visible={open}
        transparent
        animationType="fade"
        onRequestClose={close}
      >
        <Pressable
          style={styles.backdrop}
          onPress={close}
          accessibilityRole="button"
        >
          {/* Stops a tap inside the sheet from dismissing it. */}
          <Pressable
            style={[
              styles.sheet,
              { backgroundColor: theme.background.secondary },
            ]}
            onPress={() => undefined}
          >
            {reporting ? (
              <>
                <ThemedText variant="titleMedium">
                  {t("report.reason.title")}
                </ThemedText>
                {REPORT_REASONS.map((reason) => (
                  <ThemedButton
                    key={reason}
                    label={t(`report.reason.${reason}` as TranslationKey)}
                    onPress={() => void submitReport(reason)}
                    variant="secondary"
                    fullWidth
                    disabled={busy}
                  />
                ))}
                <ThemedButton
                  label={t("common.cancel")}
                  onPress={() => setReporting(false)}
                  variant="ghost"
                  fullWidth
                />
              </>
            ) : (
              <>
                {deviceFetched ? (
                  <ThemedButton
                    label={t("post.device.avoidAuthor")}
                    onPress={confirmAvoidAuthor}
                    variant="secondary"
                    fullWidth
                  />
                ) : isMine ? (
                  <ThemedButton
                    label={t("post.delete")}
                    onPress={confirmDelete}
                    variant="destructive"
                    fullWidth
                  />
                ) : (
                  <>
                    <ThemedButton
                      label={t("report.action")}
                      onPress={() => setReporting(true)}
                      variant="secondary"
                      fullWidth
                    />
                    <ThemedButton
                      label={t("block.action")}
                      onPress={confirmBlock}
                      variant="secondary"
                      fullWidth
                    />
                  </>
                )}
                <ThemedButton
                  label={t("common.cancel")}
                  onPress={close}
                  variant="ghost"
                  fullWidth
                />
              </>
            )}
          </Pressable>
        </Pressable>
      </Modal>
    </>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    justifyContent: "flex-end",
    backgroundColor: "rgba(0, 0, 0, 0.35)",
  },
  sheet: {
    gap: Spacing.xs,
    padding: Spacing.lg,
    paddingBottom: Spacing.xxl + Size.minBottomClearance,
    borderTopLeftRadius: Radius.sheet,
    borderTopRightRadius: Radius.sheet,
  },
});

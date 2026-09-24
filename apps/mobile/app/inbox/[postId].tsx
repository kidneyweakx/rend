import { allowedCategoriesAt, feedModeAt, type Post } from "@repo/core";
import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import { useCallback, useEffect, useState } from "react";
import { ScrollView, StyleSheet } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { PostCard } from "../../components/feed/PostCard";
import { ThemedSurface, ThemedText } from "../../components/themed";
import { Spacing, bottomPad } from "../../constants/DesignSystem";
import {
  localProfileKey,
  markInboxRead,
  markShown,
  openAlgorithmDatabase,
  readInboxItem,
  removeAuthors,
  removeInboxItem,
  removePosts,
  type InboxItem,
} from "../../libs/algorithm";
import { useCups } from "../../libs/cups";
import { patchProfileViewportsSync } from "../../libs/cups/viewport";
import { invalidateFeed } from "../../libs/feed/use-feed";
import { refreshInboxUnread } from "../../libs/inbox/react";
import { useT } from "../../libs/i18n";
import { useShowOriginals } from "../../libs/prefs";
import { prefs, viewport } from "../../libs/storage";

type DetailState =
  | { kind: "loading" }
  | { kind: "ready"; item: InboxItem; post: Post; cupName: string | null }
  | { kind: "night"; cupName: string | null }
  | { kind: "unavailable" };

/**
 * One inbox item, opened (§15.2 「點 item deep-link 到正確 cup／post」).
 *
 * Opening it switches the active cup to the one that scored the post highest,
 * so going back to Home lands in the cup the item belongs to, and records the
 * post as shown there — it has been read, and the feed should not serve it
 * again as if it were new.
 *
 * A post that has been withdrawn since is removed and the screen says so. The
 * snapshot is never drawn as if it were still live (rule 8).
 */
export default function InboxItemScreen() {
  const t = useT();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const [showOriginals] = useShowOriginals();
  const { selectCup, state: cups } = useCups();
  const params = useLocalSearchParams<{ postId: string }>();
  const postId = typeof params.postId === "string" ? params.postId : "";
  const [state, setState] = useState<DetailState>({ kind: "loading" });

  useEffect(() => {
    let cancelled = false;
    const profileKey = localProfileKey(prefs);
    (async () => {
      const db = await openAlgorithmDatabase();
      const item = await readInboxItem(db, profileKey, postId);
      if (cancelled) return;
      if (!item || item.post === null) {
        if (item) await removeInboxItem(db, profileKey, postId);
        await refreshInboxUnread();
        if (!cancelled) setState({ kind: "unavailable" });
        return;
      }

      const target =
        [item.primaryCupId, ...item.cupIds]
          .map((cupId) => cups.cups.find((cup) => cup.id === cupId))
          .find(Boolean) ?? null;
      const cupName = target?.name ?? null;
      const allowed = new Set(allowedCategoriesAt(feedModeAt(new Date()) === "night_snack"));
      if (!allowed.has(item.post.category)) {
        setState({ kind: "night", cupName });
        return;
      }

      if (target) {
        selectCup(target.id);
        await markShown(db, profileKey, target.id, [postId]);
      }
      await markInboxRead(db, profileKey, postId, Date.now());
      await refreshInboxUnread();
      if (!cancelled) setState({ kind: "ready", cupName, item, post: item.post });
    })().catch(() => {
      if (!cancelled) setState({ kind: "unavailable" });
    });
    return () => {
      cancelled = true;
    };
    // Resolve once per item. The cup list is read at open time on purpose:
    // re-running when the cup switch below saves would loop.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [postId]);

  const withdraw = useCallback(
    async (kind: "post" | "author", id: string) => {
      const profileKey = localProfileKey(prefs);
      // §6.3: gone from the reservoir, every cup's screenful and the inbox.
      patchProfileViewportsSync(
        viewport,
        profileKey,
        kind === "post" ? { postIds: [id] } : { authorIds: [id] },
      );
      try {
        const db = await openAlgorithmDatabase();
        if (kind === "post") await removePosts(db, profileKey, [id]);
        else await removeAuthors(db, profileKey, [id]);
      } finally {
        invalidateFeed();
        await refreshInboxUnread();
        router.back();
      }
    },
    [router],
  );

  const title =
    state.kind === "ready" || state.kind === "night"
      ? (state.cupName ?? t("inbox.title"))
      : t("inbox.title");

  return (
    <>
      <Stack.Screen options={{ title }} />
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={[
          styles.content,
          { paddingBottom: bottomPad(insets) + Spacing.xl },
        ]}
      >
        {state.kind === "loading" ? (
          <ThemedText variant="bodySmall" tone="secondary">
            {t("common.loading")}
          </ThemedText>
        ) : state.kind === "unavailable" ? (
          <ThemedSurface variant="sunken" padded style={styles.notice}>
            <ThemedText variant="titleMedium">{t("inbox.unavailable.title")}</ThemedText>
            <ThemedText variant="bodySmall" tone="secondary">
              {t("inbox.unavailable.body")}
            </ThemedText>
          </ThemedSurface>
        ) : state.kind === "night" ? (
          <ThemedSurface variant="sunken" padded style={styles.notice}>
            <ThemedText variant="bodyMedium" tone="secondary">
              {t("inbox.night")}
            </ThemedText>
          </ThemedSurface>
        ) : (
          <>
            <ThemedText variant="caption" tone="secondary">
              {t("inbox.because", {
                cup: state.cupName ?? "",
                labels: [...new Set(state.item.matched.map((match) => match.label))].join("、"),
              })}
            </ThemedText>
            <PostCard
              post={state.post}
              alwaysShowOriginal={showOriginals}
              onChanged={(post) => setState({ ...state, post })}
              onRemoved={(id) => void withdraw("post", id)}
              onAuthorBlocked={(authorId) => void withdraw("author", authorId)}
            />
          </>
        )}
      </ScrollView>
    </>
  );
}

const styles = StyleSheet.create({
  content: {
    gap: Spacing.md,
    padding: Spacing.screenPadding,
  },
  notice: {
    gap: Spacing.xs,
  },
});

import {
  MENU_BRANCHES,
  MENU_BUNDLES,
  MENU_SHELVES,
  bundleItems,
  feedModeAt,
  menuItemsAt,
  menuItemsOn,
  type MenuBundle,
  type MenuItem,
  type MenuShelf,
} from '@repo/core';
import { Ionicons } from '@expo/vector-icons';
import { Stack, useRouter } from 'expo-router';
import { useMemo, useState } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { MiniCup } from '../../components/cups/art/Glyphs';
import { categoryTint, teaPalette } from '../../components/cups/art/palette';
import { MenuBoard } from '../../components/sources/MenuBoard';
import { MenuItemRow } from '../../components/sources/MenuItemRow';
import { TasteSheet } from '../../components/sources/TasteSheet';
import { ThemedButton, ThemedSurface, ThemedText } from '../../components/themed';
import { IconSize, Radius, Size, Spacing } from '../../constants/DesignSystem';
import { useTheme } from '../../context/ThemeContext';
import { useDeviceSources, useFetchMode } from '../../libs/fediverse';
import { isOnDeviceList, orderSource, tasteSource } from '../../libs/fediverse/order';
import { readServerModeSync } from '../../libs/feed/server-mode';
import { useT, type TranslationKey } from '../../libs/i18n';
import { hapticsBridge } from '../../modules/haptics/hapticsBridge';

/**
 * 聯邦飲料單 — the reader's catalogue, as a drink shop's menu.
 *
 * Every line is a real tag or account at a real branch, Taiwan first, with
 * the category a person declared for it. Nothing here is ranked by volume: the
 * order is the menu's (`@repo/core` `source-menu.ts`), and there is no
 * "popular" anything. Picking a line opens 試喝 — the source is read right
 * then, and the three sample cups are the cooled posts that would actually
 * land — so a stale line on the menu turns into an honest 「讀不到」 instead of
 * a subscription that stays empty.
 *
 * The server has nothing to do with any of it until someone chooses 「交給
 * xrend」 for a source: the menu ships in the app, the taste is this phone's
 * own read, and the list stays on this phone.
 */
export default function MenuScreen() {
  const t = useT();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { theme } = useTheme();
  // Re-renders the 「已在清單」 ticks when the list changes underneath.
  useDeviceSources();

  // After 23:00 only food shows up in the feed anyway; opening the menu on the
  // food shelf is being straight about that, not steering.
  const night = (readServerModeSync() ?? feedModeAt(new Date())) === 'night_snack';
  const [shelf, setShelf] = useState<MenuShelf>(night ? 'food' : 'cat');
  const [tasting, setTasting] = useState<MenuItem | null>(null);
  const [bundle, setBundle] = useState<MenuBundle | null>(null);

  const items = menuItemsOn(shelf);

  return (
    <View style={[styles.screen, { backgroundColor: theme.background.primary }]}>
      <Stack.Screen options={{ title: t('menu.title') }} />
      <ScrollView contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + Spacing.xxl }]}>
        <MenuBoard>
          <ThemedText variant="headlineMedium">{t('menu.board.title')}</ThemedText>
          <ThemedText variant="captionSmall" tone="secondary">
            {t('menu.board.subtitle')}
          </ThemedText>
        </MenuBoard>

        {night ? (
          <ThemedSurface variant="sunken" padded>
            <ThemedText variant="bodySmall" tone="secondary">
              {t('menu.night')}
            </ThemedText>
          </ThemedSurface>
        ) : null}

        {/* 套餐 */}
        <View style={styles.section}>
          <ThemedText variant="titleLarge">{t('menu.bundles')}</ThemedText>
          <ThemedText variant="captionSmall" tone="tertiary">
            {t('menu.bundles.help')}
          </ThemedText>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.bundles}>
            {MENU_BUNDLES.map((entry) => (
              <BundleCard key={entry.id} bundle={entry} onPress={() => setBundle(entry)} />
            ))}
          </ScrollView>
        </View>

        {/* 單點 */}
        <View style={styles.section}>
          <ThemedText variant="titleLarge">{t('menu.single')}</ThemedText>
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.shelves}
            accessibilityRole="tablist">
            {MENU_SHELVES.map((option) => (
              <ThemedButton
                key={option}
                size="sm"
                variant={shelf === option ? 'primary' : 'secondary'}
                haptic="selection"
                label={t(`menu.shelf.${option}` as TranslationKey)}
                onPress={() => setShelf(option)}
              />
            ))}
          </ScrollView>
          {shelf === 'people' ? (
            <ThemedText variant="captionSmall" tone="tertiary">
              {t('menu.shelf.people.help')}
            </ThemedText>
          ) : shelf === 'world' ? (
            <ThemedText variant="captionSmall" tone="tertiary">
              {t('menu.shelf.world.help')}
            </ThemedText>
          ) : null}
          <View style={styles.list}>
            {items.map((item) => (
              <MenuItemRow
                key={item.id}
                source={item.source}
                category={item.category}
                onList={isOnDeviceList(item.source)}
                onPress={() => setTasting(item)}
              />
            ))}
          </View>
        </View>

        {/* 分店 */}
        <View style={styles.section}>
          <ThemedText variant="titleLarge">{t('menu.branches')}</ThemedText>
          <ThemedText variant="captionSmall" tone="tertiary">
            {t('menu.branches.help')}
          </ThemedText>
          <View style={styles.list}>
            {MENU_BRANCHES.map((branch) => {
              const doors = [
                branch.reads.tags ? t('menu.branch.tags') : null,
                branch.reads.directory ? t('menu.branch.directory') : null,
                !branch.reads.tags ? t('menu.branch.peopleOnly') : null,
              ].filter(Boolean);
              const count = menuItemsAt(branch.host).length;
              return (
                <Pressable
                  key={branch.host}
                  accessibilityRole="button"
                  accessibilityLabel={`${branch.host}, ${doors.join('、')}`}
                  onPress={() => router.push(`/source/branch/${encodeURIComponent(branch.host)}`)}
                  style={[styles.branch, { backgroundColor: theme.background.secondary, borderColor: theme.glassBorder }]}>
                  <Ionicons
                    name={branch.region === 'tw' ? 'storefront-outline' : 'airplane-outline'}
                    size={IconSize.md}
                    color={theme.accent}
                  />
                  <View style={styles.flex}>
                    <ThemedText variant="titleSmall">{branch.host}</ThemedText>
                    <ThemedText variant="captionSmall" tone="tertiary" numberOfLines={1}>
                      {[t(`menu.region.${branch.region}` as TranslationKey), ...doors].join(' · ')}
                    </ThemedText>
                    {count > 0 ? (
                      <ThemedText variant="captionSmall" tone="secondary">
                        {t('menu.branch.onMenu', { count })}
                      </ThemedText>
                    ) : null}
                  </View>
                  <Ionicons name="chevron-forward" size={IconSize.sm} color={theme.text.tertiary} />
                </Pressable>
              );
            })}
          </View>
        </View>

        <View style={styles.actions}>
          <View style={styles.flex}>
            <ThemedButton
              variant="secondary"
              label={t('menu.more')}
              onPress={() => router.push('/source/discover')}
              fullWidth
            />
          </View>
          <View style={styles.flex}>
            <ThemedButton
              variant="secondary"
              label={t('menu.custom')}
              onPress={() => router.push('/source/add')}
              fullWidth
            />
          </View>
        </View>
      </ScrollView>

      {tasting ? (
        <TasteSheet source={tasting.source} category={tasting.category} onClose={() => setTasting(null)} />
      ) : null}
      {bundle ? <BundleSheet bundle={bundle} onClose={() => setBundle(null)} /> : null}
    </View>
  );
}

function BundleCard({ bundle, onPress }: { bundle: MenuBundle; onPress: () => void }) {
  const t = useT();
  const { theme, isDark } = useTheme();
  const items = bundleItems(bundle);
  const palettes = useMemo(
    () => items.map((item) => teaPalette(theme, isDark, categoryTint(theme, item.category))),
    [items, theme, isDark]
  );
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={t(`menu.bundle.${bundle.id}` as TranslationKey)}
      accessibilityHint={items.map((item) => (item.source.kind === 'tag' ? `#${item.source.tag}` : item.source.user)).join('、')}
      onPress={onPress}>
      <ThemedSurface variant="card" style={styles.bundleCard}>
        <View style={styles.bundleCups}>
          {palettes.map((palette, index) => (
            <MiniCup key={index} palette={palette} size={30} pearls={3} />
          ))}
        </View>
        <ThemedText variant="titleSmall">{t(`menu.bundle.${bundle.id}` as TranslationKey)}</ThemedText>
        <ThemedText variant="captionSmall" tone="secondary" numberOfLines={2}>
          {items.map((item) => (item.source.kind === 'tag' ? `#${item.source.tag}` : `@${item.source.user}`)).join(' ')}
        </ThemedText>
      </ThemedSurface>
    </Pressable>
  );
}

type LineState = 'waiting' | 'tasting' | 'ordered' | 'already' | 'unreadable' | 'failed';

/**
 * 整份點: taste each line, order the ones that answer, and say which did not.
 * One at a time, never in parallel — most of a bundle is one branch, and a
 * burst of reads at one host is exactly what gets a phone rate-limited.
 */
function BundleSheet({ bundle, onClose }: { bundle: MenuBundle; onClose: () => void }) {
  const t = useT();
  const insets = useSafeAreaInsets();
  const { theme } = useTheme();
  const [where] = useFetchMode();
  const items = bundleItems(bundle);
  const [lines, setLines] = useState<Record<string, LineState>>(() =>
    Object.fromEntries(items.map((item) => [item.id, isOnDeviceList(item.source) ? 'already' : 'waiting']))
  );
  const [running, setRunning] = useState(false);
  const done = !running && Object.values(lines).every((state) => state !== 'waiting' && state !== 'tasting');

  const run = async () => {
    setRunning(true);
    for (const item of items) {
      if (lines[item.id] === 'already') continue;
      setLines((current) => ({ ...current, [item.id]: 'tasting' }));
      const tasted = await tasteSource(item.source, item.category, where);
      let next: LineState = 'failed';
      if (tasted.ok && !tasted.taste.probe.readable) next = 'unreadable';
      else if (tasted.ok) {
        const ordered = await orderSource(item.source, item.category, tasted.taste);
        next = ordered.ok ? 'ordered' : !ordered.ok && ordered.reason === 'duplicate' ? 'already' : 'failed';
      }
      setLines((current) => ({ ...current, [item.id]: next }));
    }
    setRunning(false);
    hapticsBridge.success();
  };

  return (
    <Modal transparent visible animationType="slide" onRequestClose={onClose}>
      <View style={styles.overlay}>
        <Pressable style={styles.backdrop} onPress={running ? undefined : onClose} accessibilityLabel={t('common.close')} />
        <View style={[styles.sheet, { backgroundColor: theme.background.secondary, paddingBottom: insets.bottom + Spacing.lg }]}>
          <ThemedText variant="headlineMedium">{t(`menu.bundle.${bundle.id}` as TranslationKey)}</ThemedText>
          <ThemedText variant="bodySmall" tone="secondary">
            {t(where === 'device' ? 'menu.bundle.where.device' : 'menu.bundle.where.server')}
          </ThemedText>
          <View style={styles.list}>
            {items.map((item) => (
              <View key={item.id} style={styles.bundleLine}>
                <ThemedText variant="bodyMedium" style={styles.flex} numberOfLines={1}>
                  {item.source.kind === 'tag' ? `#${item.source.tag}` : `@${item.source.user}`}
                  <ThemedText variant="captionSmall" tone="tertiary">
                    {`  ${item.source.host}`}
                  </ThemedText>
                </ThemedText>
                <ThemedText
                  variant="captionSmall"
                  tone={lines[item.id] === 'ordered' ? 'success' : lines[item.id] === 'failed' || lines[item.id] === 'unreadable' ? 'error' : 'tertiary'}>
                  {t(`menu.bundle.line.${lines[item.id] ?? 'waiting'}` as TranslationKey)}
                </ThemedText>
              </View>
            ))}
          </View>
          {done ? (
            <ThemedButton label={t('common.done')} onPress={onClose} fullWidth />
          ) : (
            <ThemedButton
              size="lg"
              haptic="none"
              label={running ? t('menu.bundle.running') : t('menu.bundle.order')}
              loading={running}
              disabled={running}
              onPress={() => void run()}
              fullWidth
            />
          )}
          {!running && !done ? (
            <ThemedButton variant="ghost" label={t('common.cancel')} onPress={onClose} fullWidth />
          ) : null}
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  content: { gap: Spacing.xl, padding: Spacing.screenPadding, alignItems: 'stretch' },
  section: { gap: Spacing.sm },
  bundles: { gap: Spacing.sm, paddingRight: Spacing.screenPadding },
  bundleCard: { width: 176, gap: Spacing.xs, padding: Spacing.md, borderRadius: Radius.lg },
  bundleCups: { flexDirection: 'row', gap: 2 },
  shelves: { gap: Spacing.xs, paddingRight: Spacing.screenPadding },
  list: { gap: Spacing.xs },
  branch: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.sm,
    minHeight: Size.recommendedTouchTarget,
    padding: Spacing.md,
    borderRadius: Radius.lg,
    borderWidth: StyleSheet.hairlineWidth,
  },
  flex: { flex: 1 },
  actions: { flexDirection: 'row', gap: Spacing.sm },
  overlay: { flex: 1, justifyContent: 'flex-end' },
  backdrop: { ...StyleSheet.absoluteFill, backgroundColor: 'rgba(0,0,0,0.35)' },
  sheet: {
    gap: Spacing.md,
    padding: Spacing.xl,
    borderTopLeftRadius: Radius.sheet,
    borderTopRightRadius: Radius.sheet,
  },
  bundleLine: { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm, minHeight: 32 },
});

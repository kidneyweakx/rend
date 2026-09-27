import {
  checkActorSource,
  checkTagSource,
  menuBranch,
  menuItemFor,
  menuItemsAt,
  normalizeHost,
  readBranchDirectory,
  type DirectoryPerson,
  type MenuItem,
  type PostCategory,
  type SourceRef,
} from '@repo/core';
import { Image } from 'expo-image';
import { Stack, useLocalSearchParams } from 'expo-router';
import { useEffect, useMemo, useReducer, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { MenuItemRow } from '../../../components/sources/MenuItemRow';
import { TasteSheet } from '../../../components/sources/TasteSheet';
import { ThemedButton, ThemedInput, ThemedText } from '../../../components/themed';
import { Radius, Size, Spacing } from '../../../constants/DesignSystem';
import { useTheme } from '../../../context/ThemeContext';
import { useDeviceSources } from '../../../libs/fediverse';
import { isOnDeviceList } from '../../../libs/fediverse/order';
import { useT, type TranslationKey } from '../../../libs/i18n';

type Directory =
  | { kind: 'loading' }
  | { kind: 'ready'; people: DirectoryPerson[] }
  | { kind: 'error'; problem: 'unreachable' | 'unsupported' };

type Ordering = { source: SourceRef; category: PostCategory | null; displayName?: string | null } | null;

/**
 * 分店 — one instance, and every way into it we know of.
 *
 * Works for any host, not only the ones on the menu: FediDB's directory lands
 * here too. For a menu branch the doors it opens are known (and written in
 * `source-menu.ts`); for any other host both doors are simply tried, and the
 * screen reports what answered.
 *
 * The people list is the branch's own opt-in directory, read from this phone —
 * see `fediverse/directory.ts` for why no stranger is ever hand-picked.
 */
export default function BranchScreen() {
  const params = useLocalSearchParams<{ host: string }>();
  const host = normalizeHost(typeof params.host === 'string' ? params.host : '');
  const t = useT();
  const insets = useSafeAreaInsets();
  const { theme } = useTheme();
  useDeviceSources();

  const branch = menuBranch(host);
  const items = menuItemsAt(host);
  const tryTags = branch?.reads.tags ?? true;
  const tryDirectory = branch?.reads.directory ?? true;

  const [ordering, setOrdering] = useState<Ordering>(null);
  const [tag, setTag] = useState('');
  const [user, setUser] = useState('');
  const [directory, setDirectory] = useReducer(
    (_: Directory, next: Directory) => next,
    { kind: 'loading' } as Directory
  );

  useEffect(() => {
    if (!tryDirectory || !host) return;
    let cancelled = false;
    setDirectory({ kind: 'loading' });
    void readBranchDirectory(host).then((read) => {
      if (cancelled) return;
      setDirectory(read.ok ? { kind: 'ready', people: read.people } : { kind: 'error', problem: read.problem });
    });
    return () => {
      cancelled = true;
    };
  }, [host, tryDirectory]);

  const tagCheck = useMemo(() => (tag.trim() ? checkTagSource(host, tag) : null), [host, tag]);
  const userCheck = useMemo(() => (user.trim() ? checkActorSource(user, host) : null), [host, user]);

  const openTyped = (source: SourceRef) => {
    // A typed source that happens to be a menu line keeps the menu's category.
    const known: MenuItem | undefined = menuItemFor(source);
    setOrdering({ source, category: known?.category ?? null });
  };

  return (
    <View style={[styles.screen, { backgroundColor: theme.background.primary }]}>
      <Stack.Screen options={{ title: host }} />
      <ScrollView
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + Spacing.xxl }]}>
        <ThemedText variant="bodySmall" tone="secondary">
          {branch
            ? t(`menu.branch.about.${branch.reads.tags ? 'tags' : 'people'}` as TranslationKey)
            : t('menu.branch.about.unknown')}
        </ThemedText>

        {/* 頻道 */}
        {tryTags ? (
          <View style={styles.section}>
            <ThemedText variant="titleLarge">{t('menu.branch.channels')}</ThemedText>
            {items
              .filter((item) => item.source.kind === 'tag')
              .map((item) => (
                <MenuItemRow
                  key={item.id}
                  source={item.source}
                  category={item.category}
                  onList={isOnDeviceList(item.source)}
                  onPress={() => setOrdering({ source: item.source, category: item.category })}
                />
              ))}
            <View style={styles.inline}>
              <View style={styles.flex}>
                <ThemedInput
                  value={tag}
                  onChangeText={setTag}
                  placeholder={t('menu.branch.tagPlaceholder')}
                  autoCapitalize="none"
                  autoCorrect={false}
                  error={tagCheck && !tagCheck.ok ? t(`sources.add.rejected.${tagCheck.reason}`) : undefined}
                />
              </View>
              <ThemedButton
                label={t('menu.taste.short')}
                disabled={!tagCheck?.ok}
                onPress={() => {
                  if (tagCheck?.ok) openTyped(tagCheck.source);
                }}
              />
            </View>
          </View>
        ) : null}

        {/* 人物 */}
        <View style={styles.section}>
          <ThemedText variant="titleLarge">{t('menu.branch.people')}</ThemedText>
          {items
            .filter((item) => item.source.kind === 'actor')
            .map((item) => (
              <MenuItemRow
                key={item.id}
                source={item.source}
                category={item.category}
                onList={isOnDeviceList(item.source)}
                onPress={() => setOrdering({ source: item.source, category: item.category })}
              />
            ))}
          <View style={styles.inline}>
            <View style={styles.flex}>
              <ThemedInput
                value={user}
                onChangeText={setUser}
                placeholder={t('menu.branch.userPlaceholder', { host })}
                autoCapitalize="none"
                autoCorrect={false}
                error={userCheck && !userCheck.ok ? t(`sources.add.rejected.${userCheck.reason}`) : undefined}
              />
            </View>
            <ThemedButton
              label={t('menu.taste.short')}
              disabled={!userCheck?.ok}
              onPress={() => {
                if (userCheck?.ok) openTyped(userCheck.source);
              }}
            />
          </View>

          {tryDirectory ? (
            <>
              <ThemedText variant="captionSmall" tone="tertiary">
                {t('menu.directory.credit', { host })}
              </ThemedText>
              {directory.kind === 'loading' ? (
                <ThemedText variant="bodySmall" tone="tertiary">
                  {t('common.loading')}
                </ThemedText>
              ) : directory.kind === 'error' ? (
                <ThemedText variant="bodySmall" tone="secondary">
                  {t(`menu.directory.${directory.problem}` as TranslationKey)}
                </ThemedText>
              ) : directory.people.length === 0 ? (
                <ThemedText variant="bodySmall" tone="secondary">
                  {t('menu.directory.empty')}
                </ThemedText>
              ) : (
                directory.people.map((person) => (
                  <PersonRow
                    key={person.handle}
                    person={person}
                    onList={isOnDeviceList(person.source)}
                    onPress={() =>
                      setOrdering({ source: person.source, category: null, displayName: person.displayName })
                    }
                  />
                ))
              )}
            </>
          ) : (
            <ThemedText variant="captionSmall" tone="tertiary">
              {t('menu.directory.none', { host })}
            </ThemedText>
          )}
        </View>
      </ScrollView>

      {ordering ? (
        <TasteSheet
          source={ordering.source}
          category={ordering.category}
          displayName={ordering.displayName}
          onClose={() => setOrdering(null)}
        />
      ) : null}
    </View>
  );
}

/** A person from the branch's directory. No counts — see `directory.ts`. */
function PersonRow({
  person,
  onList,
  onPress,
}: {
  person: DirectoryPerson;
  onList: boolean;
  onPress: () => void;
}) {
  const { theme } = useTheme();
  const t = useT();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={[person.displayName ?? person.handle, person.handle, onList ? t('menu.onList') : null]
        .filter(Boolean)
        .join(', ')}
      onPress={onPress}
      style={[styles.person, { backgroundColor: theme.background.secondary, borderColor: theme.glassBorder }]}>
      {person.avatar ? (
        <Image
          source={{ uri: person.avatar }}
          style={[styles.avatar, { backgroundColor: theme.background.tertiary }]}
          accessibilityIgnoresInvertColors
        />
      ) : (
        <View style={[styles.avatar, { backgroundColor: theme.background.tertiary }]} />
      )}
      <View style={styles.flex}>
        <ThemedText variant="titleSmall" numberOfLines={1}>
          {person.displayName ?? person.handle}
        </ThemedText>
        <ThemedText variant="captionSmall" tone="tertiary" numberOfLines={1}>
          {person.handle}
        </ThemedText>
        {person.bio ? (
          <ThemedText variant="captionSmall" tone="secondary" numberOfLines={2}>
            {person.bio}
          </ThemedText>
        ) : null}
      </View>
      {onList ? (
        <ThemedText variant="captionSmall" tone="success">
          {t('menu.onList')}
        </ThemedText>
      ) : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  content: { gap: Spacing.xl, padding: Spacing.screenPadding },
  section: { gap: Spacing.xs },
  inline: { flexDirection: 'row', alignItems: 'flex-start', gap: Spacing.xs },
  flex: { flex: 1 },
  person: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.sm,
    minHeight: Size.recommendedTouchTarget,
    padding: Spacing.sm,
    borderRadius: Radius.lg,
    borderWidth: StyleSheet.hairlineWidth,
  },
  avatar: { width: Size.avatarMedium, height: Size.avatarMedium, borderRadius: Radius.md },
});

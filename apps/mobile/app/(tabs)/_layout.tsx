import { Ionicons } from '@expo/vector-icons';
import { Tabs, useRouter } from 'expo-router';
import { StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ThemedIconButton } from '../../components/themed';
import { FloatingTabBar, Radius, Shadow, Size } from '../../constants/DesignSystem';
import { useTheme } from '../../context/ThemeContext';
import { useCanWrite } from '../../libs/auth/use-can-write';
import { useT, type TranslationKey } from '../../libs/i18n';

// A structural subset of react-navigation's `BottomTabBarProps` — only the
// members this bar actually reads. expo-router vendors the real type under
// `expo-router/build/react-navigation/...`, a private path that has moved
// between versions; describing what we use is both honest about the contract
// and immune to that. The `tabBar` assignment below is still typechecked,
// because the full props type is assignable to this narrower one.
interface TabBarProps {
  state: { index: number; routes: { key: string; name: string }[] };
  navigation: {
    emit(event: {
      type: 'tabPress';
      target: string;
      canPreventDefault: true;
    }): { defaultPrevented: boolean };
    navigate(name: string): void;
  };
}

const TABS: {
  name: string;
  labelKey: TranslationKey;
  icon: keyof typeof Ionicons.glyphMap;
  iconOutline: keyof typeof Ionicons.glyphMap;
}[] = [
  { name: 'index', labelKey: 'tab.feed', icon: 'cloud', iconOutline: 'cloud-outline' },
  { name: 'search', labelKey: 'tab.search', icon: 'search', iconOutline: 'search-outline' },
  // 訂閱 — the fediverse sources someone chose to read, and the FediDB server
  // directory they chose them from.
  { name: 'sources', labelKey: 'tab.sources', icon: 'planet', iconOutline: 'planet-outline' },
  { name: 'settings', labelKey: 'tab.settings', icon: 'options', iconOutline: 'options-outline' },
];

function FloatingBar({ state, navigation }: TabBarProps) {
  const { theme } = useTheme();
  const t = useT();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { requireAccount } = useCanWrite();

  return (
    <View
      style={[
        styles.wrapper,
        { paddingBottom: Math.max(insets.bottom, FloatingTabBar.fallbackBottom) },
      ]}
      // The bar floats over the list, so the gaps either side of it have to let
      // touches through to the content underneath.
      pointerEvents="box-none">
      <View style={styles.row} pointerEvents="box-none">
        <View
          style={[
            styles.pill,
            { backgroundColor: theme.background.secondary, borderColor: theme.glassBorder },
            Shadow.medium,
          ]}>
          {TABS.map((tab) => {
            const route = state.routes.find((r) => r.name === tab.name);
            if (!route) return null;
            const focused = state.routes[state.index]?.name === tab.name;

            return (
              <ThemedIconButton
                key={tab.name}
                accessibilityLabel={t(tab.labelKey)}
                accessibilityRole="tab"
                accessibilityState={{ selected: focused }}
                color={focused ? theme.accent : theme.text.tertiary}
                icon={(color, size) => (
                  <Ionicons name={focused ? tab.icon : tab.iconOutline} size={size} color={color} />
                )}
                onPress={() => {
                  const event = navigation.emit({
                    type: 'tabPress',
                    target: route.key,
                    canPreventDefault: true,
                  });
                  if (!focused && !event.defaultPrevented) navigation.navigate(tab.name);
                }}
              />
            );
          })}
        </View>

        <ThemedIconButton
          accessibilityLabel={t('tab.compose')}
          variant="accent"
          size={FloatingTabBar.fabSize}
          style={Shadow.medium}
          icon={(color, size) => <Ionicons name="add" size={size} color={color} />}
          onPress={() => {
            if (!requireAccount()) return;
            router.push('/compose');
          }}
        />
      </View>
    </View>
  );
}

export default function TabsLayout() {
  const { theme } = useTheme();
  const t = useT();

  return (
    <Tabs
      tabBar={(props) => <FloatingBar {...props} />}
      screenOptions={{
        headerShown: false,
        headerStyle: { backgroundColor: theme.background.primary },
        headerTintColor: theme.text.primary,
        headerShadowVisible: false,
        sceneStyle: { backgroundColor: theme.background.primary },
      }}>
      <Tabs.Screen name="index" options={{ title: t('tab.feed') }} />
      <Tabs.Screen name="search" options={{ title: t('tab.search') }} />
      <Tabs.Screen name="sources" options={{ title: t('tab.sources') }} />
      <Tabs.Screen name="settings" options={{ title: t('tab.settings'), headerShown: true }} />
    </Tabs>
  );
}

const styles = StyleSheet.create({
  wrapper: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    alignItems: 'center',
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: FloatingTabBar.gap,
    width: '100%',
    maxWidth: FloatingTabBar.maxWidth,
  },
  pill: {
    // `flex: 1` on the pill with a fixed-size FAB beside it: the pill absorbs
    // whatever width the screen has, the compose button never changes size.
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    height: FloatingTabBar.height,
    minHeight: Size.minTouchTarget,
    paddingHorizontal: FloatingTabBar.pillPaddingHorizontal,
    borderRadius: Radius.full,
    borderWidth: StyleSheet.hairlineWidth,
  },
});

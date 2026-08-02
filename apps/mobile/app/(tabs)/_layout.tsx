import { Ionicons } from '@expo/vector-icons';
import { Tabs } from 'expo-router';
import { TabBar } from '../../constants/DesignSystem';
import { useTheme } from '../../context/ThemeContext';
import { useT } from '../../libs/i18n';

export default function TabsLayout() {
  const { theme } = useTheme();
  const t = useT();

  return (
    <Tabs
      screenOptions={{
        tabBarActiveTintColor: theme.accent,
        tabBarInactiveTintColor: theme.text.tertiary,
        tabBarStyle: {
          backgroundColor: theme.background.secondary,
          borderTopColor: theme.glassBorder,
          height: TabBar.height,
        },
        tabBarLabelStyle: { fontSize: TabBar.labelSize },
        headerStyle: { backgroundColor: theme.background.primary },
        headerTintColor: theme.text.primary,
        headerShadowVisible: false,
        sceneStyle: { backgroundColor: theme.background.primary },
      }}>
      <Tabs.Screen
        name="index"
        options={{
          title: t('tab.feed'),
          headerShown: false,
          tabBarIcon: ({ color }) => (
            <Ionicons name="cloud-outline" size={TabBar.iconSize} color={color} />
          ),
        }}
      />
      <Tabs.Screen
        name="search"
        options={{
          title: t('tab.search'),
          headerShown: false,
          tabBarIcon: ({ color }) => (
            <Ionicons name="search-outline" size={TabBar.iconSize} color={color} />
          ),
        }}
      />
      <Tabs.Screen
        name="settings"
        options={{
          title: t('tab.settings'),
          tabBarIcon: ({ color }) => (
            <Ionicons name="options-outline" size={TabBar.iconSize} color={color} />
          ),
        }}
      />
    </Tabs>
  );
}

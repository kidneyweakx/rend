import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { ThemeProvider, useTheme } from '../context/ThemeContext';
import { useSession } from '../libs/auth/use-session';
import { I18nProvider, useT } from '../libs/i18n';

/**
 * Providers only. Anything that needs the theme has to live below
 * `<ThemeProvider>`, which is why the navigator is a separate component.
 */
export default function RootLayout() {
  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <SafeAreaProvider>
        <ThemeProvider>
          <I18nProvider>
            <RootNavigator />
          </I18nProvider>
        </ThemeProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}

function RootNavigator() {
  const { theme, isDark } = useTheme();
  const t = useT();
  // Read synchronously from MMKV, so the very first frame is already either the
  // app or the sign-in screen — never a flash of one before the other.
  const session = useSession();

  return (
    <>
      <StatusBar style={isDark ? 'light' : 'dark'} />
      <Stack
        screenOptions={{
          headerStyle: { backgroundColor: theme.background.primary },
          headerTintColor: theme.text.primary,
          headerShadowVisible: false,
          contentStyle: { backgroundColor: theme.background.primary },
        }}>
        <Stack.Protected guard={session !== null}>
          <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
          <Stack.Screen
            name="compose"
            options={{
              presentation: 'modal',
              title: t('compose.title'),
              headerShown: false,
            }}
          />
        </Stack.Protected>

        <Stack.Protected guard={session === null}>
          <Stack.Screen name="sign-in" options={{ headerShown: false }} />
        </Stack.Protected>
      </Stack>
    </>
  );
}

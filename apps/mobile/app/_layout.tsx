import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { ThemeProvider, useTheme } from '../context/ThemeContext';
import { useGuest } from '../libs/auth/use-guest';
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
  // 「先看看」. Both guards below are true at once for a guest, on purpose: the
  // tabs are reachable, and so is the sign-in screen, so a write attempt can
  // push it on top rather than replacing the app underneath.
  const guest = useGuest();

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
        <Stack.Protected guard={session !== null || guest}>
          <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
        </Stack.Protected>

        {/* Composing needs an account, so the route does not exist without one.
            The FAB already checks, but a gate that only lives on the button is
            one deep link away from not being a gate. */}
        <Stack.Protected guard={session !== null}>
          <Stack.Screen
            name="compose"
            options={{
              presentation: 'modal',
              title: t('compose.title'),
              headerShown: false,
            }}
          />
        </Stack.Protected>

        {/* 聯邦訂閱. The directory is readable as a guest — it is a list of
            other people's public servers — but subscribing writes to an
            account, so those two screens need one. */}
        <Stack.Screen name="source/discover" options={{ title: t('directory.title') }} />
        <Stack.Protected guard={session !== null}>
          <Stack.Screen name="source/add" options={{ title: t('sources.add.title') }} />
          <Stack.Screen name="source/[id]" options={{ title: t('sources.title') }} />
        </Stack.Protected>

        <Stack.Protected guard={session === null}>
          <Stack.Screen name="sign-in" options={{ headerShown: false }} />
        </Stack.Protected>
      </Stack>
    </>
  );
}

import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { ThemeProvider, useTheme } from '../context/ThemeContext';
import { routeAccess } from '../libs/auth/route-access';
import { useGuest } from '../libs/auth/use-guest';
import { useSession } from '../libs/auth/use-session';
import { I18nProvider, useT } from '../libs/i18n';
import { useRevenueCatIdentity } from '../libs/subscription/revenuecat';
import { useInboxAlertRouting, usePushLifecycle } from '../libs/push/native';
// Side effect: defines the wake task at module scope, as expo-task-manager
// requires for a background launch to find it (§15.3).
import '../libs/push/background';
import { GuestMergePrompt } from '../components/cups/GuestMergePrompt';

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
  // Every guard on this navigator, in one testable place — a screen left
  // ungated becomes a candidate initial route, which is how a first launch
  // once opened onto the server directory. See `route-access.ts`.
  const access = routeAccess({ signedIn: session !== null, guest });
  // RevenueCat's app_user_id *is* the xrend userId (spec §3.5). Here, because
  // this is the one place that sees every way a session starts or ends —
  // sign-in, sign-out, the 401 handler, account deletion. A guest never
  // configures the SDK, so no anonymous store id is minted for them.
  useRevenueCatIdentity(session?.userId ?? null);
  // Same reason for the push token: it follows the session. Unregistering on
  // the way *out* happens before the session is cleared (`signOutWithPush`),
  // because by the time this sees null the token can no longer authenticate.
  usePushLifecycle(session?.userId ?? null);
  // A tapped info alert opens its inbox item, cold start included.
  useInboxAlertRouting();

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
        <Stack.Protected guard={access.tabs}>
          <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
          <Stack.Screen
            name="benchmark/embedding"
            options={{ title: t('benchmark.embedding.title') }}
          />
          {/* The Local Info Inbox (§15.2). Local-only, so a guest has one too —
              but behind the tabs guard, never a candidate initial route. */}
          <Stack.Screen name="inbox/index" options={{ title: t('inbox.title') }} />
          <Stack.Screen name="inbox/[postId]" options={{ title: t('inbox.title') }} />
        </Stack.Protected>

        {/* Composing needs an account, so the route does not exist without one.
            The FAB already checks, but a gate that only lives on the button is
            one deep link away from not being a gate. */}
        <Stack.Protected guard={access.compose}>
          <Stack.Screen
            name="compose"
            options={{
              presentation: 'modal',
              title: t('compose.title'),
              headerShown: false,
            }}
          />
        </Stack.Protected>

        {/* 聯邦訂閱. Both of these are readable as a guest — a list of other
            people's public servers, and a source's public posts — so they sit
            behind the same guard as the tabs rather than behind a session.
            You reach them from the 訂閱 tab, which is behind that guard too.

            Inside a guard and not outside one, even though neither needs an
            account: **an unguarded screen is a candidate initial route.** On a
            fresh install nothing else here is rendered — no session, no guest
            choice yet — so an unguarded `source/discover` won, and the app
            opened straight onto the server directory instead of sign-in. The
            Settings screen is now the technical source entry point. */}
        <Stack.Protected guard={access.browseSources}>
          <Stack.Screen name="source/menu" options={{ title: t('menu.title') }} />
          <Stack.Screen name="source/branch/[host]" options={{ title: '' }} />
          <Stack.Screen name="source/discover" options={{ title: t('directory.title') }} />
          <Stack.Screen name="source/[id]" options={{ title: t('sources.title') }} />
        </Stack.Protected>

        {/* Same gate as the tabs: a guest can add a source this phone reads by
            itself. Only the "let xrend fetch it" option needs a session, and
            the add screen decides that, not the navigator. */}
        <Stack.Protected guard={access.addSource}>
          <Stack.Screen name="source/add" options={{ title: t('sources.add.title') }} />
        </Stack.Protected>

        <Stack.Protected guard={access.signIn}>
          <Stack.Screen name="sign-in" options={{ headerShown: false }} />
        </Stack.Protected>
      </Stack>
      <GuestMergePrompt />
    </>
  );
}

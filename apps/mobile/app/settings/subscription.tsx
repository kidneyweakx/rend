import { Ionicons } from '@expo/vector-icons';
import {
  AI_FREE_MONTHLY_QUOTA,
  AI_QUOTA_TIMEZONE,
  type SubscriptionState,
  type SubscriptionStatus,
} from '@repo/core';
import * as WebBrowser from 'expo-web-browser';
import { Stack } from 'expo-router';
import { useEffect, useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ThemedButton, ThemedSurface, ThemedText } from '../../components/themed';
import { IconSize, Spacing } from '../../constants/DesignSystem';
import { useTheme } from '../../context/ThemeContext';
import { BASE_URL } from '../../libs/api/client';
import { useSession } from '../../libs/auth/use-session';
import { formatDate } from '../../libs/format';
import { useI18n, useT, type TranslationKey } from '../../libs/i18n';
import { purchaseGate } from '../../libs/subscription/purchase-options';
import {
  loadOffers,
  openManageSubscriptions,
  purchase,
  restoreStorePurchases,
  storeConfigured,
  type StoreOffer,
} from '../../libs/subscription/revenuecat';
import { useKnownSubscription } from '../../libs/subscription/store';
import { loadSubscription, reconcileWithServer } from '../../libs/subscription/sync';

/**
 * 幫忙付水費 — spec.md §3.
 *
 * Everything this screen says about the account comes from the server. The
 * store SDK only shows products and takes payment; after it does, the server is
 * asked what changed (invariant B7).
 *
 * 「不包含什麼」 comes before 「包含什麼」 and is drawn bigger, on purpose: §3.1
 * says that column matters more. The two questions behind it — does paying make
 * anyone louder on someone else's screen, does the free version get worse to
 * make paying worth it — are the whole reason this can be sold at all.
 */
export default function SubscriptionScreen() {
  const t = useT();
  const insets = useSafeAreaInsets();
  const { theme } = useTheme();
  const session = useSession();
  const userId = session?.userId ?? null;

  // The cache is the one copy: seeded synchronously for the first frame
  // (rule 10), rewritten by every server answer.
  const known = useKnownSubscription(userId);
  const [loadFailed, setLoadFailed] = useState(false);

  // A silent refresh on every visit — the cached answer stays on screen.
  useEffect(() => {
    if (!userId) return;
    const controller = new AbortController();
    loadSubscription(userId, controller.signal)
      .then(() => setLoadFailed(false))
      .catch(() => {
        if (!controller.signal.aborted) setLoadFailed(true);
      });
    return () => controller.abort();
  }, [userId]);

  const state = known.kind === 'known' ? known.state : null;

  return (
    <View style={[styles.screen, { backgroundColor: theme.background.primary }]}>
      <Stack.Screen options={{ title: t('subscription.title') }} />

      <ScrollView
        contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + Spacing.xxl }]}>
        <ThemedText variant="bodyMedium" tone="secondary">
          {t('subscription.intro')}
        </ThemedText>

        {known.kind === 'absent' ? (
          // Not an error: the instance simply sells nothing.
          <ThemedText variant="bodyMedium" tone="secondary">
            {t('subscription.absent')}
          </ThemedText>
        ) : state ? (
          <StatusCard state={state} />
        ) : loadFailed ? (
          <ThemedText variant="bodySmall" tone="error">
            {t('subscription.loadFailed')}
          </ThemedText>
        ) : userId ? (
          <ThemedText variant="bodySmall" tone="tertiary">
            {t('common.loading')}
          </ThemedText>
        ) : null}

        <ExcludesCard />
        <IncludesNote />

        {known.kind !== 'absent' && userId ? (
          <>
            <PurchaseBlock userId={userId} state={state} />
            <RestoreBlock userId={userId} />
          </>
        ) : null}
      </ScrollView>
    </View>
  );
}

function statusKey(status: SubscriptionStatus): TranslationKey {
  return `subscription.status.${status}`;
}

function StatusCard({ state }: { state: SubscriptionState }) {
  const t = useT();
  const { language } = useI18n();
  const live = state.status === 'active' || state.status === 'grace';

  return (
    <ThemedSurface variant="card" padded style={styles.card}>
      <ThemedText variant="titleSmall" tone="secondary">
        {t('subscription.status.title')}
      </ThemedText>
      <ThemedText variant="titleLarge">{t(statusKey(state.status))}</ThemedText>
      {state.expiresAt !== null && state.status !== 'revoked' ? (
        <ThemedText variant="bodySmall" tone="secondary">
          {live
            ? t('subscription.status.until', { date: formatDate(state.expiresAt, language) })
            : t('subscription.status.endedOn', { date: formatDate(state.expiresAt, language) })}
        </ThemedText>
      ) : null}

      <View style={styles.divider} />

      <ThemedText variant="titleSmall" tone="secondary">
        {t('subscription.quota.title')}
      </ThemedText>
      <ThemedText variant="bodyMedium">
        {state.aiQuota === null
          ? t('subscription.quota.none')
          : state.aiQuota.remaining === null || state.aiQuota.limit === null
            ? t('subscription.quota.unlimited')
            : t('subscription.quota.free', {
                remaining: state.aiQuota.remaining,
                limit: state.aiQuota.limit,
                date: formatDate(state.aiQuota.resetsAt, language, AI_QUOTA_TIMEZONE),
              })}
      </ThemedText>
    </ThemedSurface>
  );
}

/** spec §3.1's 「不賣」 table, in its order. */
const EXCLUDED = ['reach', 'softener', 'night', 'capybara', 'badge', 'ads'] as const;

function ExcludesCard() {
  const t = useT();
  const { theme } = useTheme();

  return (
    <ThemedSurface variant="outlined" padded style={styles.card}>
      <ThemedText variant="headlineMedium">{t('subscription.excludes.title')}</ThemedText>
      <ThemedText variant="bodySmall" tone="secondary">
        {t('subscription.excludes.body')}
      </ThemedText>
      {EXCLUDED.map((item) => (
        <View key={item} style={styles.excluded}>
          <Ionicons name="close-circle-outline" size={IconSize.md} color={theme.text.secondary} />
          <View style={styles.excludedCopy}>
            <ThemedText variant="titleMedium">
              {t(`subscription.excludes.${item}` as TranslationKey)}
            </ThemedText>
            <ThemedText variant="bodySmall" tone="secondary">
              {t(`subscription.excludes.${item}.why` as TranslationKey)}
            </ThemedText>
          </View>
        </View>
      ))}
    </ThemedSurface>
  );
}

/** Deliberately quieter than the card above it. */
function IncludesNote() {
  const t = useT();
  return (
    <View style={styles.includes}>
      <ThemedText variant="titleSmall" tone="secondary">
        {t('subscription.includes.title')}
      </ThemedText>
      <ThemedText variant="bodySmall" tone="secondary">
        {`・${t('subscription.includes.ai', { limit: AI_FREE_MONTHLY_QUOTA })}`}
      </ThemedText>
      <ThemedText variant="bodySmall" tone="secondary">
        {`・${t('subscription.includes.water')}`}
      </ThemedText>
    </View>
  );
}

type Offers =
  | { kind: 'loading' }
  | { kind: 'ready'; offers: StoreOffer[] }
  | { kind: 'failed' };

type BuyMessage =
  | 'confirming'
  | 'done'
  | 'unconfirmed'
  | 'pending'
  | 'failed'
  | 'identity';

/**
 * Products, prices and the buy buttons. Owns its own state (rule 9): nothing
 * above it needs to know an offering is loading.
 */
function PurchaseBlock({ userId, state }: { userId: string; state: SubscriptionState | null }) {
  const t = useT();
  const gate = purchaseGate({ state, storeConfigured, signedIn: true });
  const [offers, setOffers] = useState<Offers>({ kind: 'loading' });
  const [buying, setBuying] = useState<string | null>(null);
  const [message, setMessage] = useState<BuyMessage | null>(null);

  const shouldLoad = gate.kind === 'offer';
  useEffect(() => {
    if (!shouldLoad) return;
    let cancelled = false;
    loadOffers()
      .then((loaded) => {
        if (!cancelled) setOffers({ kind: 'ready', offers: loaded });
      })
      .catch(() => {
        if (!cancelled) setOffers({ kind: 'failed' });
      });
    return () => {
      cancelled = true;
    };
  }, [shouldLoad]);

  const buy = async (offer: StoreOffer) => {
    if (buying) return;
    setBuying(offer.id);
    setMessage(null);
    try {
      const outcome = await purchase(userId, offer);
      if (outcome.kind === 'cancelled') return;
      if (outcome.kind !== 'purchased') {
        setMessage(outcome.kind);
        return;
      }
      // Paid is not entitled. The server says what this account has now.
      setMessage('confirming');
      const result = await reconcileWithServer(userId);
      setMessage(result === 'ok' ? 'done' : 'unconfirmed');
    } finally {
      setBuying(null);
    }
  };

  if (gate.kind === 'hidden') return null;

  return (
    <View style={styles.block}>
      <ThemedText variant="titleMedium">{t('subscription.buy.title')}</ThemedText>

      {gate.kind === 'subscribed' ? (
        <>
          <ThemedText variant="bodySmall" tone="secondary">
            {t('subscription.buy.subscribed')}
          </ThemedText>
          <ThemedButton
            variant="secondary"
            label={t('subscription.manage')}
            onPress={() => void openManageSubscriptions()}
            fullWidth
          />
        </>
      ) : gate.kind === 'no_ai' ? (
        <ThemedText variant="bodySmall" tone="secondary">
          {t('subscription.buy.noAi')}
        </ThemedText>
      ) : offers.kind === 'loading' ? (
        <ThemedText variant="bodySmall" tone="tertiary">
          {t('subscription.buy.loading')}
        </ThemedText>
      ) : offers.kind === 'failed' ? (
        <ThemedText variant="bodySmall" tone="error">
          {t('subscription.buy.unavailable')}
        </ThemedText>
      ) : offers.offers.length === 0 ? (
        <ThemedText variant="bodySmall" tone="secondary">
          {t('subscription.buy.empty')}
        </ThemedText>
      ) : (
        <>
          {offers.offers.map((offer) => (
            <ThemedButton
              key={offer.id}
              variant={offer.period === 'monthly' ? 'primary' : 'outline'}
              size="lg"
              // The price is the store's string, in the buyer's storefront.
              label={t(`subscription.buy.${offer.period}`, { price: offer.priceString })}
              onPress={() => void buy(offer)}
              loading={buying === offer.id}
              disabled={buying !== null && buying !== offer.id}
              fullWidth
            />
          ))}
          <ThemedText variant="captionSmall" tone="tertiary">
            {t('subscription.buy.terms')}
          </ThemedText>
          <LegalLinks />
        </>
      )}

      {message ? (
        <ThemedText
          variant="bodySmall"
          tone={message === 'done' ? 'success' : message === 'confirming' ? 'secondary' : 'error'}>
          {t(`subscription.buy.${message}`)}
        </ThemedText>
      ) : null}
    </View>
  );
}

/** App Review 3.1.2 wants these next to an auto-renewing purchase. Served by the same Worker. */
function LegalLinks() {
  const t = useT();
  return (
    <View style={styles.legal}>
      <ThemedButton
        variant="ghost"
        label={t('subscription.terms')}
        onPress={() => void WebBrowser.openBrowserAsync(`${BASE_URL}/terms`)}
      />
      <ThemedButton
        variant="ghost"
        label={t('subscription.privacy')}
        onPress={() => void WebBrowser.openBrowserAsync(`${BASE_URL}/privacy`)}
      />
    </View>
  );
}

type RestoreMessage = 'done' | 'unreachable' | 'storeFailed';

/**
 * 還原購買. Syncs this Apple ID's receipts to RevenueCat under this account
 * (when the build has a store at all), then asks the server — which asks
 * RevenueCat directly. The server's answer is what gets shown.
 */
function RestoreBlock({ userId }: { userId: string }) {
  const t = useT();
  const known = useKnownSubscription(userId);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<RestoreMessage | null>(null);

  const restore = async () => {
    if (busy) return;
    setBusy(true);
    setMessage(null);
    try {
      if (!(await restoreStorePurchases(userId))) {
        setMessage('storeFailed');
        return;
      }
      const result = await reconcileWithServer(userId);
      setMessage(result === 'unreachable' ? 'unreachable' : 'done');
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={styles.block}>
      <ThemedButton
        variant="secondary"
        label={t('subscription.restore')}
        onPress={() => void restore()}
        loading={busy}
        fullWidth
      />
      <ThemedText variant="captionSmall" tone="tertiary">
        {t('subscription.restore.help')}
      </ThemedText>
      {message === 'done' && known.kind === 'known' ? (
        <ThemedText variant="bodySmall" tone="secondary">
          {t('subscription.restore.done', { status: t(statusKey(known.state.status)) })}
        </ThemedText>
      ) : message === 'unreachable' || message === 'storeFailed' ? (
        <ThemedText variant="bodySmall" tone="error">
          {t(`subscription.restore.${message}`)}
        </ThemedText>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  content: { gap: Spacing.lg, padding: Spacing.screenPadding },
  card: { gap: Spacing.xs },
  divider: { height: Spacing.xs },
  excluded: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: Spacing.sm,
    paddingTop: Spacing.xs,
  },
  excludedCopy: { flex: 1, gap: Spacing.xxs },
  includes: { gap: Spacing.xxs, paddingHorizontal: Spacing.xxs },
  block: { gap: Spacing.sm },
  legal: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Spacing.xs,
  },
});

/**
 * The paywall.
 *
 * Three rules it follows, all of which cost conversions and are worth it.
 *
 * **The prices come from the store, not from us.** @kiwi/pricing says what
 * Kiwi asks for, in USD; App Store Connect decides what a person is actually
 * charged in their own currency, with their own tax and rounding. Showing a
 * converted dollar figure beside a checkout that charges something else is
 * how an app gets accused of hiding the price. The USD figures appear only
 * when the store has not answered — labelled as approximate.
 *
 * **It says what the free plan still does.** A paywall that implies the app
 * stops working is a paywall people screenshot angrily. Manual entry stays
 * unlimited, export never goes away, and saying so is both true and the thing
 * that makes the paid plan feel like a choice.
 *
 * **It does not pretend a purchase happened.** After the sheet closes the app
 * asks the API what it is entitled to, because the API is what will enforce
 * it. If the webhook has not landed yet the screen says "confirming" rather
 * than unlocking optimistically and taking it away a second later.
 */

import { BRAND } from '@kiwi/brand';
import type { AccountStatus, KiwiClient } from '@kiwi/client';
import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import {
  PurchaseCancelled,
  buy,
  loadOffers,
  purchasesConfigured,
  restore,
  type Offer,
} from '../purchases.ts';
import { useTheme, type as typeScale } from '../theme.ts';
import { LegalLinks } from './Legal.tsx';

/** "$7.99" from 799 — only ever shown as an approximation. */
function approximate(amountMinor: number, currency: string): string {
  const major = (amountMinor / 100).toFixed(2);
  return currency === 'USD' ? `$${major}` : `${major} ${currency}`;
}

export function Paywall({
  client,
  account,
  onClose,
  onChanged,
}: {
  client: KiwiClient;
  account: AccountStatus;
  onClose: () => void;
  onChanged: (next: AccountStatus) => void;
}) {
  const theme = useTheme();
  const [offers, setOffers] = useState<Offer[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void loadOffers()
      .then((loaded) => {
        if (!cancelled) setOffers(loaded);
      })
      .catch(() => {
        // The store being unreachable is not worth an error screen: the plan
        // list below still explains what is on offer.
        if (!cancelled) setOffers([]);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  /** Asks the server what we are entitled to now. Never assumes. */
  const refresh = useCallback(async () => {
    const next = await client.account();
    onChanged(next);
    return next;
  }, [client, onChanged]);

  const purchase = useCallback(
    async (offer: Offer) => {
      setBusy(offer.id);
      setNote(null);
      try {
        await buy(offer);
        const next = await refresh();
        if (next.plan === 'free') {
          // Paid, but the webhook has not reached the server yet. Saying so is
          // better than unlocking and then taking it back.
          setNote('Thank you — confirming with the App Store. This can take a moment.');
        } else {
          onClose();
        }
      } catch (cause) {
        if (cause instanceof PurchaseCancelled) return;
        setNote(cause instanceof Error ? cause.message : String(cause));
      } finally {
        setBusy(null);
      }
    },
    [onClose, refresh],
  );

  const startTrial = useCallback(async () => {
    setBusy('trial');
    setNote(null);
    try {
      await client.startTrial();
      await refresh();
      onClose();
    } catch (cause) {
      setNote(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(null);
    }
  }, [client, onClose, refresh]);

  const offerFor = (productId: string) =>
    offers.find((offer) => offer.productId === productId) ?? null;

  return (
    <ScrollView
      style={{ backgroundColor: theme.paper }}
      contentContainerStyle={{ padding: 20, paddingBottom: 60 }}
    >
      <Pressable onPress={onClose} style={{ alignSelf: 'flex-end' }}>
        <Text style={[typeScale.body, { color: theme.accent }]}>Close</Text>
      </Pressable>

      <Text style={[typeScale.title, { color: theme.ink, marginTop: 8 }]}>
        {account.lapsed ? 'Pick up where you left off' : `More of ${BRAND.shortName}`}
      </Text>

      <Text style={[typeScale.meta, { color: theme.muted, marginTop: 8 }]}>
        {account.lapsed
          ? 'Your ledger is exactly as you left it. Nothing was removed, and export still works.'
          : 'Manual entry and export stay unlimited on the free plan, always.'}
      </Text>

      {account.onTrial && (
        <Text style={[typeScale.meta, { color: theme.accent, marginTop: 8 }]}>
          {account.trialDaysLeft} {account.trialDaysLeft === 1 ? 'day' : 'days'} of your trial left.
        </Text>
      )}

      {account.plans
        .filter((plan) => plan.id !== 'free')
        .map((plan) => (
          <View
            key={plan.id}
            style={[styles.card, { borderColor: theme.ruleStrong, backgroundColor: theme.surface }]}
          >
            <Text style={[typeScale.section, { color: theme.ink }]}>{plan.name.toUpperCase()}</Text>
            <Text style={[typeScale.meta, { color: theme.muted, marginTop: 4 }]}>
              {plan.tagline}
            </Text>

            {plan.features.map((feature) => (
              <Text
                key={feature}
                style={[typeScale.meta, { color: theme.ink2, marginTop: 6 }]}
              >
                · {feature}
              </Text>
            ))}

            <View style={styles.buttons}>
              {(['yearly', 'monthly'] as const).map((period) => {
                const price = period === 'yearly' ? plan.yearly : plan.monthly;
                if (price === undefined) return null;
                const offer = offerFor(price.productId);
                const label = offer?.priceText ?? `${approximate(price.amountMinor, price.currency)}*`;
                const working = busy === offer?.id;

                return (
                  <Pressable
                    key={period}
                    disabled={offer === null || busy !== null}
                    onPress={() => offer !== null && void purchase(offer)}
                    style={[
                      styles.button,
                      {
                        borderColor: period === 'yearly' ? theme.accent : theme.ruleStrong,
                        backgroundColor: period === 'yearly' ? theme.accent : theme.surface,
                        opacity: offer === null ? 0.5 : 1,
                      },
                    ]}
                  >
                    {working ? (
                      <ActivityIndicator color={theme.onAccent} />
                    ) : (
                      <Text
                        style={[
                          typeScale.meta,
                          { color: period === 'yearly' ? theme.onAccent : theme.ink },
                        ]}
                      >
                        {label} {period === 'yearly' ? 'a year' : 'a month'}
                      </Text>
                    )}
                  </Pressable>
                );
              })}
            </View>
          </View>
        ))}

      {offers.length === 0 && (
        <Text style={[typeScale.meta, { color: theme.muted, marginTop: 14 }]}>
          {purchasesConfigured
            ? '* Approximate. The App Store sets the price in your own currency, and that is what you will be charged.'
            : `* Approximate, and nothing can be bought in this build — no store key is configured. ${BRAND.shortName} is not charging anyone yet.`}
        </Text>
      )}

      {!account.onTrial && !account.lapsed && account.plan === 'free' && (
        <Pressable
          disabled={busy !== null}
          onPress={() => void startTrial()}
          style={[styles.trial, { borderColor: theme.ruleStrong }]}
        >
          <Text style={[typeScale.body, { color: theme.ink }]}>
            Try Plus free for {account.trialDays} days
          </Text>
          <Text style={[typeScale.meta, { color: theme.muted, marginTop: 2 }]}>
            No card, and nothing starts charging when it ends.
          </Text>
        </Pressable>
      )}

      {purchasesConfigured && (
        <Pressable
          disabled={busy !== null}
          onPress={() => {
            setBusy('restore');
            void restore()
              .then(refresh)
              .then(() => setNote('Restored.'))
              .catch((cause: unknown) =>
                setNote(cause instanceof Error ? cause.message : String(cause)),
              )
              .finally(() => setBusy(null));
          }}
          style={{ marginTop: 18 }}
        >
          <Text style={[typeScale.meta, { color: theme.accent }]}>
            Restore a subscription bought on another device
          </Text>
        </Pressable>
      )}

      {note !== null && (
        <Text style={[typeScale.meta, { color: theme.ink2, marginTop: 14 }]}>{note}</Text>
      )}

      <LegalLinks align="center" />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  card: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 4,
    padding: 16,
    marginTop: 20,
  },
  buttons: { flexDirection: 'row', gap: 8, marginTop: 16, flexWrap: 'wrap' },
  button: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 3,
    paddingHorizontal: 14,
    paddingVertical: 9,
  },
  trial: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 4,
    padding: 16,
    marginTop: 20,
  },
});

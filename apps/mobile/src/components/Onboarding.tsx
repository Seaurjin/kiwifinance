/**
 * The two questions worth asking before anybody has used anything.
 *
 * **Which currency do you think in.** A server-wide default cannot be right
 * for the US, the UK, Canada and Australia at once, and getting it wrong
 * means every figure a new user sees is labelled in a currency they do not
 * think in. It is also the one setting that stops being changeable: every
 * transaction stores the rate it was converted at, so once anything has been
 * recorded, changing the base currency would restate the lot without saying
 * so. Asking now is the only time asking is cheap.
 *
 * **Where you heard about us.** The only question whose answer changes what
 * gets built next, and the only one that cannot be recovered later — nobody
 * remembers in March which post brought them in.
 *
 * Both are skippable, and skipping leaves a working ledger. A sign-up flow
 * that cannot be got past is a sign-up flow people abandon.
 */

import { BRAND } from '@kiwi/brand';
import type { KiwiClient } from '@kiwi/client';
import { useCallback, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useTheme, type as typeScale } from '../theme.ts';

/**
 * The first markets, in the order the plan puts them, and the two that the
 * multi-currency case is actually about. Anything else is typed in — a list
 * of 180 currencies is a scroll, not a choice.
 */
const COMMON = ['USD', 'GBP', 'CAD', 'AUD', 'EUR', 'SGD'] as const;

const SOURCES = [
  'A friend',
  'Reddit',
  'The App Store',
  'X / Twitter',
  'A search',
  'Somewhere else',
] as const;

export function Onboarding({
  client,
  currentCurrency,
  onDone,
}: {
  client: KiwiClient;
  currentCurrency: string;
  onDone: () => void;
}) {
  const theme = useTheme();
  const [currency, setCurrency] = useState(currentCurrency);
  const [typed, setTyped] = useState('');
  const [heardFrom, setHeardFrom] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const chosen = (typed.trim() === '' ? currency : typed.trim()).toUpperCase();

  const submit = useCallback(
    async (skip: boolean) => {
      setBusy(true);
      setError(null);
      try {
        await client.onboarding(
          skip
            ? {}
            : {
                baseCurrency: chosen,
                ...(heardFrom === null ? {} : { heardFrom }),
              },
        );
        onDone();
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : String(cause));
      } finally {
        setBusy(false);
      }
    },
    [chosen, client, heardFrom, onDone],
  );

  return (
    <ScrollView
      style={{ backgroundColor: theme.paper }}
      contentContainerStyle={{ padding: 20, paddingTop: 70, paddingBottom: 60 }}
    >
      <Text style={[typeScale.eyebrow, { color: theme.muted }]}>
        {BRAND.name.toUpperCase()}
      </Text>
      <Text style={[typeScale.title, { color: theme.ink, marginTop: 6 }]}>
        Which currency do you think in?
      </Text>
      <Text style={[typeScale.meta, { color: theme.muted, marginTop: 8 }]}>
        Everything is totalled in this one. You can spend in any currency — what you paid is kept
        as you paid it, at the rate on the day. This is the one thing to get right now: once
        you’ve recorded something, changing it would quietly restate every figure.
      </Text>

      <View style={styles.row}>
        {COMMON.map((code) => {
          const active = chosen === code;
          return (
            <Pressable
              key={code}
              onPress={() => {
                setTyped('');
                setCurrency(code);
              }}
              style={[
                styles.chip,
                {
                  borderColor: active ? theme.accent : theme.ruleStrong,
                  backgroundColor: active ? theme.accent : theme.surface,
                },
              ]}
            >
              <Text style={[typeScale.meta, { color: active ? theme.onAccent : theme.ink }]}>
                {code}
              </Text>
            </Pressable>
          );
        })}
      </View>

      <TextInput
        value={typed}
        onChangeText={(next) => setTyped(next.toUpperCase().slice(0, 3))}
        placeholder="Another code, e.g. JPY"
        placeholderTextColor={theme.muted}
        autoCapitalize="characters"
        autoCorrect={false}
        maxLength={3}
        style={[
          styles.input,
          { borderColor: theme.ruleStrong, color: theme.ink, backgroundColor: theme.surface },
        ]}
      />

      <Text style={[typeScale.section, { color: theme.muted, marginTop: 34 }]}>
        HOW DID YOU FIND {BRAND.shortName.toUpperCase()}?
      </Text>
      <View style={styles.row}>
        {SOURCES.map((source) => {
          const active = heardFrom === source;
          return (
            <Pressable
              key={source}
              onPress={() => setHeardFrom(active ? null : source)}
              style={[
                styles.chip,
                {
                  borderColor: active ? theme.accent : theme.ruleStrong,
                  backgroundColor: active ? theme.accent : theme.surface,
                },
              ]}
            >
              <Text style={[typeScale.meta, { color: active ? theme.onAccent : theme.ink }]}>
                {source}
              </Text>
            </Pressable>
          );
        })}
      </View>

      {error !== null && (
        <Text style={[typeScale.meta, { color: theme.risk, marginTop: 16 }]}>{error}</Text>
      )}

      <Pressable
        disabled={busy}
        onPress={() => void submit(false)}
        style={[styles.primary, { backgroundColor: theme.accent }]}
      >
        {busy ? (
          <ActivityIndicator color={theme.onAccent} />
        ) : (
          <Text style={[typeScale.body, { color: theme.onAccent }]}>
            Start in {chosen.length === 3 ? chosen : currentCurrency}
          </Text>
        )}
      </Pressable>

      <Pressable disabled={busy} onPress={() => void submit(true)} style={{ marginTop: 16 }}>
        <Text style={[typeScale.meta, { color: theme.muted, textAlign: 'center' }]}>
          Skip — use {currentCurrency}
        </Text>
      </Pressable>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', gap: 8, marginTop: 16, flexWrap: 'wrap' },
  chip: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 3,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  input: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 3,
    paddingHorizontal: 12,
    paddingVertical: 10,
    marginTop: 12,
  },
  primary: { borderRadius: 3, paddingVertical: 14, alignItems: 'center', marginTop: 34 },
});

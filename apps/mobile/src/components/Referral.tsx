/**
 * Your code, and somebody else's.
 *
 * The same block as the web's, for the same reason: sharing a code and using
 * one are the same subject, and putting the claim field on a different screen
 * puts it where nobody looks. The window for using a code is the first day.
 *
 * It does not offer to buy anything. The iPhone app sells through Apple, and
 * a referral here buys trial days rather than a discount, which is what keeps
 * this out of the rules about what an app may offer outside the store.
 */

import type { AccountStatus, KiwiClient } from '@kiwi/client';
import { useCallback, useState } from 'react';
import { Pressable, Share, StyleSheet, Text, TextInput, View } from 'react-native';
import { useTheme, type as typeScale } from '../theme.ts';

export function Referral({
  client,
  account,
  onClaimed,
}: {
  client: KiwiClient;
  account: AccountStatus;
  onClaimed: () => void;
}) {
  const theme = useTheme();
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  const { referral } = account;

  const claim = useCallback(async () => {
    setBusy(true);
    setNote(null);
    try {
      const response = await client.claimReferral(code.trim());
      setNote(response.message);
      setCode('');
      onClaimed();
    } catch (cause) {
      setNote(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }, [client, code, onClaimed]);

  return (
    <View style={{ marginTop: 28 }}>
      <Text style={[typeScale.section, { color: theme.ink }]}>INVITE SOMEONE</Text>

      <Text style={[typeScale.meta, { color: theme.ink2, marginTop: 8 }]}>
        You both get {referral.days} days added to your trial. If they go on to subscribe, you
        get another {referral.monthDays} days of Plus.
      </Text>

      <Text style={[typeScale.title, { color: theme.ink, marginTop: 10, letterSpacing: 2 }]}>
        {referral.code}
      </Text>

      <Pressable
        accessibilityRole="button"
        onPress={() => {
          // The share sheet rather than a clipboard copy: on a phone the code
          // is going into a message, and one tap gets it there.
          void Share.share({ message: `Use my code ${referral.code}` }).catch(() => undefined);
        }}
        style={[styles.button, { borderColor: theme.ruleStrong }]}
      >
        <Text style={[typeScale.meta, { color: theme.ink }]}>Share my code</Text>
      </Pressable>

      {referral.payingFriends > 0 && (
        <Text style={[typeScale.meta, { color: theme.ink2, marginTop: 12 }]}>
          {referral.payingFriends} of them subscribed — {referral.payingFriends * referral.monthDays}{' '}
          more days of Plus.
        </Text>
      )}

      {/*
        Days we owe but have not applied, which happens when a month is earned
        while this account is itself subscribed. An unexplained zero where
        somebody expected a reward reads as "we gave you nothing".
      */}
      {referral.heldDays > 0 && (
        <Text style={[typeScale.meta, { color: theme.ink2, marginTop: 12 }]}>
          {referral.heldDays} days of Plus are waiting. They start the day your subscription ends,
          so none of them go to waste.
        </Text>
      )}

      {referral.claims > 0 && (
        <Text style={[typeScale.meta, { color: theme.ink2, marginTop: 12 }]}>
          {referral.claims} {referral.claims === 1 ? 'person has' : 'people have'} joined on it —{' '}
          {referral.daysEarned} days earned
          {referral.daysEarned >= referral.maxDays
            ? `, the ${referral.maxDays}-day maximum. Your code still works.`
            : '.'}
        </Text>
      )}

      {!referral.claimed && (
        <View style={styles.row}>
          <TextInput
            value={code}
            onChangeText={(next) => setCode(next.toUpperCase())}
            placeholder="Someone's code"
            placeholderTextColor={theme.muted}
            autoCapitalize="characters"
            autoCorrect={false}
            accessibilityLabel="A referral code you were sent"
            style={[styles.input, { borderColor: theme.rule, color: theme.ink, flex: 1 }]}
          />
          <Pressable
            disabled={busy || code.trim().length < 4}
            onPress={() => void claim()}
            style={[
              styles.button,
              { borderColor: theme.ruleStrong, opacity: busy || code.trim().length < 4 ? 0.4 : 1 },
            ]}
          >
            <Text style={[typeScale.meta, { color: theme.ink }]}>{busy ? '…' : 'Use it'}</Text>
          </Pressable>
        </View>
      )}

      {note !== null && (
        <Text style={[typeScale.meta, { color: theme.ink2, marginTop: 12 }]}>{note}</Text>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', gap: 8, marginTop: 14, alignItems: 'center' },
  input: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 3,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  button: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 3,
    paddingHorizontal: 14,
    paddingVertical: 9,
    marginTop: 14,
    alignSelf: 'flex-start',
  },
});

/**
 * Deleting the account, from inside the app.
 *
 * App Review requires this for anything that can create an account, and it
 * has to delete rather than deactivate. But the reason to build it properly
 * is not App Review: somebody who wants to leave and cannot find how is
 * somebody who leaves a one-star review instead, and the easiest way to be
 * trusted with a year of financial records is to be visibly easy to leave.
 *
 * Two things it does not do. It does not hide behind a support email. And it
 * does not pretend the sign-in is gone — the identity lives with the provider,
 * which the API has no admin credential for, so the screen says what remains
 * rather than letting the user discover it next time they sign in.
 *
 * It asks for the words to be typed. A single destructive tap on a screen
 * reached by accident is how somebody loses a year of records, and an
 * "are you sure?" dialog is dismissed without reading.
 */

import { BRAND } from '@kiwi/brand';
import type { KiwiClient } from '@kiwi/client';
import { useCallback, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { useTheme, type as typeScale } from '../theme.ts';
import { LegalLinks } from './Legal.tsx';

const PHRASE = 'delete';

export function DeleteAccount({
  client,
  onDeleted,
}: {
  client: KiwiClient;
  onDeleted: () => void;
}) {
  const theme = useTheme();
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<string | null>(null);

  const confirmed = typed.trim().toLowerCase() === PHRASE;

  const run = useCallback(async () => {
    setBusy(true);
    setResult(null);
    try {
      const response = await client.deleteAccount();
      setResult(response.message);
      onDeleted();
    } catch (cause) {
      setResult(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }, [client, onDeleted]);

  if (!open) {
    return (
      <Pressable onPress={() => setOpen(true)}>
        <Text style={[typeScale.meta, { color: theme.muted }]}>Delete my account</Text>
      </Pressable>
    );
  }

  return (
    <View>
      <Text style={[typeScale.body, { color: theme.ink }]}>
        This removes every transaction, report and setting from {BRAND.shortName}’s servers. It
        cannot be undone.
      </Text>
      <Text style={[typeScale.meta, { color: theme.muted, marginTop: 8 }]}>
        If you only want your data, export it first — export works on every plan, including after
        this. Your sign-in itself is held by Apple or your email provider, not by us.
      </Text>

      <TextInput
        value={typed}
        onChangeText={setTyped}
        placeholder={`Type ${PHRASE} to confirm`}
        placeholderTextColor={theme.muted}
        autoCapitalize="none"
        autoCorrect={false}
        style={[
          styles.input,
          { borderColor: theme.ruleStrong, color: theme.ink, backgroundColor: theme.surface },
        ]}
      />

      <View style={styles.row}>
        <Pressable
          disabled={!confirmed || busy}
          onPress={() => void run()}
          style={[
            styles.button,
            { backgroundColor: confirmed ? theme.risk : theme.surface, borderColor: theme.risk },
          ]}
        >
          {busy ? (
            <ActivityIndicator color={theme.onAccent} />
          ) : (
            <Text style={[typeScale.meta, { color: confirmed ? theme.onAccent : theme.muted }]}>
              Delete everything
            </Text>
          )}
        </Pressable>

        <Pressable
          disabled={busy}
          onPress={() => {
            setOpen(false);
            setTyped('');
          }}
          style={[styles.button, { borderColor: theme.ruleStrong }]}
        >
          <Text style={[typeScale.meta, { color: theme.ink }]}>Keep my account</Text>
        </Pressable>
      </View>

      {result !== null && (
        <Text style={[typeScale.meta, { color: theme.ink2, marginTop: 14 }]}>{result}</Text>
      )}

      <LegalLinks />
    </View>
  );
}

const styles = StyleSheet.create({
  input: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 3,
    paddingHorizontal: 12,
    paddingVertical: 10,
    marginTop: 14,
  },
  row: { flexDirection: 'row', gap: 8, marginTop: 14, flexWrap: 'wrap' },
  button: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 3,
    paddingHorizontal: 14,
    paddingVertical: 9,
  },
});

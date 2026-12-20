/**
 * Signing in, on the device.
 *
 * Apple first, because it is one tap on the phone the app is already running
 * on — and because App Store Review 4.8 requires it in any app that offers
 * another third-party sign-in. Email is the fallback, and the only route on a
 * simulator, where the Apple sheet is not available at all.
 *
 * The screen never appears without a Supabase project configured: the app then
 * runs on a development token and opens straight into the ledger, which is
 * what keeps `pnpm dev:ios` a demo with nothing to sign up for.
 */

import { BRAND } from '@kiwi/brand';
import type { AuthApi, SessionStore } from '@kiwi/auth';
import * as AppleAuthentication from 'expo-apple-authentication';
import { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  SafeAreaView,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  useColorScheme,
} from 'react-native';
import { AppleSignInCancelled, appleSignInAvailable, signInWithApple } from '../apple.ts';
import { useTheme, type as typeScale } from '../theme.ts';

export function SignIn({
  api,
  store,
  onSignedIn,
}: {
  api: AuthApi;
  store: SessionStore;
  onSignedIn: () => void;
}) {
  const theme = useTheme();
  const scheme = useColorScheme();
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [appleReady, setAppleReady] = useState(false);

  useEffect(() => {
    let live = true;
    void appleSignInAvailable().then((available) => {
      if (live) setAppleReady(available);
    });
    return () => {
      live = false;
    };
  }, []);

  async function run(work: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch (cause) {
      // Cancelling is not an error. Showing "Sign in with Apple was
      // cancelled" to somebody who just pressed Cancel is noise.
      if (cause instanceof AppleSignInCancelled) return;
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }

  return (
    <SafeAreaView style={[styles.screen, { backgroundColor: theme.paper }]}>
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <Text style={[typeScale.eyebrow, { color: theme.muted }]}>
          {BRAND.name.toUpperCase()}
        </Text>
        <Text style={[typeScale.title, styles.title, { color: theme.ink }]}>
          {sent ? 'Check your email' : 'Sign in'}
        </Text>
        <Text style={[typeScale.body, styles.sub, { color: theme.ink2 }]}>
          {sent
            ? `We emailed ${email}. Enter the code from it.`
            : BRAND.tagline}
        </Text>

        {appleReady && !sent && (
          <>
            <AppleAuthentication.AppleAuthenticationButton
              buttonType={AppleAuthentication.AppleAuthenticationButtonType.SIGN_IN}
              buttonStyle={
                scheme === 'dark'
                  ? AppleAuthentication.AppleAuthenticationButtonStyle.WHITE
                  : AppleAuthentication.AppleAuthenticationButtonStyle.BLACK
              }
              cornerRadius={10}
              style={styles.appleButton}
              onPress={() =>
                void run(async () => {
                  store.adopt(await signInWithApple());
                  onSignedIn();
                })
              }
            />
            <Text style={[typeScale.meta, styles.or, { color: theme.muted }]}>or</Text>
          </>
        )}

        {!sent ? (
          <>
            <TextInput
              style={[styles.input, { borderColor: theme.rule, color: theme.ink }]}
              value={email}
              onChangeText={setEmail}
              placeholder="you@example.com"
              placeholderTextColor={theme.muted}
              keyboardType="email-address"
              autoCapitalize="none"
              autoComplete="email"
              inputMode="email"
              accessibilityLabel="Email address"
            />
            <Pressable
              accessibilityRole="button"
              disabled={busy || email.trim() === ''}
              style={[
                styles.button,
                { backgroundColor: theme.accent, opacity: busy || email.trim() === '' ? 0.5 : 1 },
              ]}
              onPress={() =>
                void run(async () => {
                  await api.sendMagicLink(email.trim());
                  setSent(true);
                })
              }
            >
              <Text style={[typeScale.body, { color: theme.onAccent }]}>Email me a code</Text>
            </Pressable>
          </>
        ) : (
          <>
            <TextInput
              style={[styles.input, { borderColor: theme.rule, color: theme.ink }]}
              value={code}
              onChangeText={setCode}
              placeholder="123456"
              placeholderTextColor={theme.muted}
              keyboardType="number-pad"
              inputMode="numeric"
              textContentType="oneTimeCode"
              accessibilityLabel="Six-digit code"
            />
            <Pressable
              accessibilityRole="button"
              disabled={busy || code.trim().length < 6}
              style={[
                styles.button,
                {
                  backgroundColor: theme.accent,
                  opacity: busy || code.trim().length < 6 ? 0.5 : 1,
                },
              ]}
              onPress={() =>
                void run(async () => {
                  store.adopt(await api.verifyEmailCode(email.trim(), code.trim()));
                  onSignedIn();
                })
              }
            >
              <Text style={[typeScale.body, { color: theme.onAccent }]}>Sign in</Text>
            </Pressable>
            <Pressable accessibilityRole="button" onPress={() => setSent(false)}>
              <Text style={[typeScale.meta, styles.quiet, { color: theme.muted }]}>
                Use another address
              </Text>
            </Pressable>
          </>
        )}

        {busy && <ActivityIndicator style={styles.spinner} color={theme.accent} />}

        {error !== null && (
          <Text style={[typeScale.meta, styles.error, { color: theme.risk }]}>{error}</Text>
        )}

        <View style={styles.footer}>
          <Text style={[typeScale.meta, { color: theme.muted }]}>
            No password. Your ledger is yours: {BRAND.shortName} can export all of it at any time,
            and an AI you connect reads only what you allow.
          </Text>
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  content: { padding: 24, paddingTop: 48, gap: 12 },
  title: { marginTop: 8 },
  sub: { marginBottom: 12, lineHeight: 21 },
  appleButton: { height: 48, width: '100%' },
  or: { textAlign: 'center', paddingVertical: 4 },
  input: {
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 14,
    paddingVertical: 13,
    fontSize: 16,
  },
  button: { borderRadius: 10, paddingVertical: 14, alignItems: 'center' },
  quiet: { textAlign: 'center', paddingVertical: 10 },
  spinner: { marginTop: 4 },
  error: { marginTop: 4, lineHeight: 18 },
  footer: { marginTop: 24 },
});

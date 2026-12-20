/**
 * Sign in with Apple, and the nonce that makes it worth having.
 *
 * The nonce is the whole security of this flow and it is easy to get subtly
 * wrong, so it is here on its own rather than buried in a component.
 *
 * Apple is given the **SHA-256 of a random value**, and binds that hash into
 * the identity token it signs. Supabase is given the **original random value**
 * and checks that hashing it reproduces what is in the token. That proves the
 * token was minted for this sign-in attempt, on this device, just now.
 *
 * Send the same string to both and the check cannot fail, which looks like it
 * works and means nothing: an identity token captured from any other sign-in
 * would be accepted. The two values are deliberately different and this file
 * is the only place that knows it.
 */

import * as AppleAuthentication from 'expo-apple-authentication';
import * as Crypto from 'expo-crypto';
import type { Session } from '@kiwi/auth';
import { authApi } from './session.ts';

/** Whether this device can offer it at all — false on a simulator, and on iOS < 13. */
export async function appleSignInAvailable(): Promise<boolean> {
  if (authApi === null) return false;
  try {
    return await AppleAuthentication.isAvailableAsync();
  } catch {
    return false;
  }
}

export class AppleSignInCancelled extends Error {
  constructor() {
    super('Sign in with Apple was cancelled.');
  }
}

/**
 * Run the native sheet and exchange what it returns for a session.
 *
 * Apple sends the name and email only on the *first* sign-in for an app, and
 * never again. Nothing here depends on either: the identity token carries the
 * stable user identifier, and that is what the account is keyed on. An app
 * that only learns someone's email on first run has a support problem it will
 * not notice for months.
 */
export async function signInWithApple(): Promise<Session> {
  if (authApi === null) {
    throw new Error('No Supabase project is configured, so there is nothing to sign in to.');
  }

  const rawNonce = randomNonce();
  const hashedNonce = await Crypto.digestStringAsync(
    Crypto.CryptoDigestAlgorithm.SHA256,
    rawNonce,
    { encoding: Crypto.CryptoEncoding.HEX },
  );

  let credential: AppleAuthentication.AppleAuthenticationCredential;
  try {
    credential = await AppleAuthentication.signInAsync({
      requestedScopes: [
        AppleAuthentication.AppleAuthenticationScope.FULL_NAME,
        AppleAuthentication.AppleAuthenticationScope.EMAIL,
      ],
      // Apple gets the hash.
      nonce: hashedNonce,
    });
  } catch (cause) {
    if ((cause as { code?: string }).code === 'ERR_REQUEST_CANCELED') {
      throw new AppleSignInCancelled();
    }
    throw cause;
  }

  const identityToken = credential.identityToken;
  if (identityToken === null) {
    throw new Error('Apple returned no identity token. Try again.');
  }

  // Supabase gets the original, and checks it against the hash in the token.
  return authApi.signInWithApple(identityToken, rawNonce);
}

/**
 * A random nonce.
 *
 * `getRandomBytes` rather than `Math.random`: a predictable nonce is no nonce,
 * because an attacker who can guess it can have a token minted for it in
 * advance.
 */
function randomNonce(): string {
  const bytes = Crypto.getRandomBytes(32);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

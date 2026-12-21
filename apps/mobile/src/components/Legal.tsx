/**
 * Links to the policy pages.
 *
 * On the paywall because App Review requires it: a subscription screen has to
 * carry working links to the terms and the privacy policy, and "working" is
 * checked by a human who taps them. On the account screen because somebody
 * looking for the policy looks there, not on a purchase screen they have
 * already dismissed.
 *
 * The text and the pages themselves live in `apps/landing/src/legal.ts`. One
 * copy, two apps, and no chance of the iPhone's version of the policy saying
 * something the web's does not.
 */

import { BRAND } from '@kiwi/brand';
import { Linking, Pressable, StyleSheet, Text, View } from 'react-native';
import { useTheme, type as typeScale } from '../theme.ts';

/**
 * Where the policy pages live.
 *
 * Configuration rather than a constant: the landing site runs on pages.dev
 * until the domain is pointed at it, and a Privacy link that 404s is the one
 * App Review will certainly tap.
 */
const SITE = (process.env['EXPO_PUBLIC_SITE_URL'] ?? `https://${BRAND.domain}`).replace(/\/+$/, '');

const LINKS = [
  { label: 'Terms of use', path: '/terms/' },
  { label: 'Privacy policy', path: '/privacy/' },
] as const;

export function LegalLinks({ align = 'left' }: { align?: 'left' | 'center' }) {
  const theme = useTheme();

  return (
    <View style={[styles.row, align === 'center' && styles.centered]}>
      {LINKS.map((link) => (
        <Pressable
          key={link.path}
          accessibilityRole="link"
          onPress={() => {
            // Not awaited and not caught beyond this: a device with no browser
            // to open the page in is not a state worth an error message.
            void Linking.openURL(`${SITE}${link.path}`).catch(() => undefined);
          }}
        >
          <Text style={[typeScale.meta, { color: theme.accent }]}>{link.label}</Text>
        </Pressable>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', gap: 16, marginTop: 18, flexWrap: 'wrap' },
  centered: { justifyContent: 'center' },
});

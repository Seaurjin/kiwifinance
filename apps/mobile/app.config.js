/**
 * The Expo config, built from the brand file.
 *
 * It is `app.config.js` rather than `app.json` so that the display name, the
 * bundle identifier, the URL scheme and the App Group all come from
 * `packages/brand/brand.json` — the same file the TypeScript and the config
 * plugin read. Renaming the product must not mean editing this file.
 *
 * CommonJS on purpose: Expo loads the config before any bundler runs, so it
 * has to be plain JavaScript requiring plain JSON.
 */

const brand = require('@kiwi/brand/brand.json');

const appGroup = `group.${brand.bundleId}`;

module.exports = {
  expo: {
    name: brand.name,
    slug: brand.slug,
    version: '0.1.0',
    orientation: 'portrait',
    scheme: brand.urlScheme,
    userInterfaceStyle: 'automatic',
    newArchEnabled: true,
    ios: {
      supportsTablet: true,
      bundleIdentifier: brand.bundleId,
      // Adds the com.apple.developer.applesignin entitlement to the generated
      // project. Without it the native sheet fails at runtime with an error
      // that does not mention entitlements, which is a long afternoon.
      usesAppleSignIn: true,
      infoPlist: {
        NSCameraUsageDescription: 'Photograph a receipt to record it.',
        NSPhotoLibraryUsageDescription: 'Read a payment screenshot to record it.',
        NSMicrophoneUsageDescription: 'Say what you spent instead of typing it.',
        // Development only: lets a build on your own device reach an API
        // running on your Mac over plain HTTP. Remove before shipping.
        NSAppTransportSecurity: { NSAllowsLocalNetworking: true },
      },
      entitlements: {
        'com.apple.security.application-groups': [appGroup],
      },
    },
    // Builds the Share Extension, the widget and the App Intents into the
    // generated project, so `expo prebuild --clean` loses nothing.
    plugins: [
      './plugins/with-native-targets.js',
      // expo-secure-store asks for the Keychain; the session's refresh token
      // is a long-lived credential and this is a finance app.
      'expo-secure-store',
      // Local notifications only — a daily nudge decided on the device. No
      // push certificate, no Apple push key, and no server that has to know
      // when it is evening where the user is.
      [
        'expo-notifications',
        {
          // The default sound is for something that needs answering now. A
          // reminder to record a coffee is not that.
          sounds: [],
        },
      ],
    ],
  },
};

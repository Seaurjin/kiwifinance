# The native iOS shell

Three things the PRD asks for have no React Native equivalent, because each
one runs in its own process outside the app:

| | What it is | Source |
|---|---|---|
| **FR-CAP-05** | Share Extension — send a screenshot, a photo or some text to Kiwi from any app | `KiwiShareExtension/` |
| **FR-CAP-06** | App Intents — Siri, Shortcuts, and Back Tap | `KiwiIntents/` |
| **FR-CAP-07** | WidgetKit — today's allowance on the home and lock screens | `KiwiWidget/` |

All three funnel into the **same capture path the app uses**: extract, then
commit, through the same API. Nothing here writes to a ledger directly and
nothing here computes a figure — the widget reads `daily_allowance` out of a
fact set the engine produced, and an intent that records a purchase leaves it
in the review queue for a person to confirm.

> **Not compiled.** These sources were written in an environment with no macOS
> and no Swift toolchain, so they have never been built or run. Treat the first
> `⌘B` as part of the work. What *has* been verified is the project the config
> plugin generates: `expo prebuild` runs on Linux, and the resulting
> `project.pbxproj` was read back and checked target by target. The TypeScript
> side is typechecked by `pnpm typecheck`.

## Why the files live here and not in `ios/`

`expo prebuild` generates `apps/mobile/ios/` and `--clean` deletes it. These
sources sit outside that folder and are added to the Xcode project **by
reference**, so regenerating the native project loses the target configuration
but never the code.

## Layout

```
KiwiShared/         compiled into every target
  KiwiConfig.swift    the App Group: base URL, ledger id, account id, cached figure
  Money.swift         formatting only; the exponent table mirrors @kiwi/core
  KiwiAPI.swift       extract · commit · the budget report the widget reads
  CaptureOutbox.swift what a capture does when it cannot be sent yet
KiwiShareExtension/ FR-CAP-05
KiwiIntents/        FR-CAP-06 — added to the app target
KiwiWidget/         FR-CAP-07
KiwiBridge/         the app's side of the App Group, called from JavaScript
```

## Setting it up

There is nothing to click. `expo prebuild` runs the config plugin in
[`../../plugins/with-native-targets.js`](../../plugins/with-native-targets.js),
which copies these sources into the generated project and creates both
extension targets with their build settings, Info.plists, entitlements, App
Group, target dependencies and the embed phase.

```bash
pnpm install
pnpm --filter @kiwi/mobile exec expo prebuild -p ios --clean
open apps/mobile/ios/*.xcworkspace
```

`apps/mobile/ios/` is generated and git-ignored: it is rebuilt from these
files, so `--clean` loses nothing.

### What the plugin does, and how to check it did

| | Check in the generated project |
|---|---|
| Copies `KiwiShared`, the two extension folders, `KiwiIntents` and `KiwiBridge` into `ios/` | the folders exist beside `KiwiFinance/` |
| Compiles `KiwiShared` into **all three** targets | each Sources phase lists `Brand.swift`, `KiwiAPI.swift`, `KiwiConfig.swift`, `CaptureOutbox.swift`, `Money.swift` |
| Writes the brand values into every Info.plist | `AppBrandName`, `AppBrandShortName`, `AppBrandURLScheme`, `AppGroupIdentifier` |
| Puts every target in the App Group | three `.entitlements` files naming `group.<bundleId>` |
| Writes the bridging header and points Swift at it | `SWIFT_OBJC_BRIDGING_HEADER` in the app's build settings |
| Makes the app depend on both extensions and embed them | two `PBXTargetDependency` entries and one **Embed App Extensions** phase containing both `.appex` |

That last row is the one with no error message when it is missing: an
extension that builds but is not embedded installs nothing, the share sheet
never appears, and Xcode reports success.

### What still needs doing by hand, once

- **Signing.** Select your team on all three targets, or let EAS manage
  credentials. Each extension needs its own App ID registered:
  `<bundleId>`, `<bundleId>.share`, `<bundleId>.widget`, plus the App Group.
- **Sign in with Apple**, when the Supabase side is configured — see
  [`docs/07-supabase-setup.md`](../../../../docs/07-supabase-setup.md).

### Back Tap

iOS has no back-tap API: it is a Shortcut the user assigns. Once the app has
run once, **Settings → Accessibility → Touch → Back Tap → Double Tap →
Kiwi: Record a purchase**. That is `LogExpenseIntent` with
`openAppWhenRun = false`, so a double tap on the back of the phone asks what
you spent and records it without the app coming to the front.

## Running it

```bash
pnpm dev                                    # the API on :8787
EXPO_PUBLIC_API_URL=http://192.168.x.x:8787 pnpm dev:ios   # a real device needs the LAN address
```

The app publishes `baseURL`, `ledgerId` and `accountId` into the App Group on
every load, so **open the app once** before trying the share sheet, an intent
or the widget. Each of them says so plainly when it has not happened yet
rather than failing silently.

`NSAllowsLocalNetworking` is set in `app.json` and in the widget's `Info.plist`
so a development build can talk to an API on your machine over plain HTTP.
**Remove both before shipping** — production is https.

## What each one does when something is wrong

| Situation | What happens |
|---|---|
| App never opened | Every surface says "Open Kiwi once so it can tell this extension where your ledger is" |
| No network while sharing text | The text goes to the outbox; the app sends it on next launch |
| A shared screenshot | Goes to the outbox and stays there — reading an image needs a vision model the API does not have yet. The app shows the count; nothing is discarded |
| Widget cannot reach the API | Shows the last figure the app cached, labelled with the time it was computed |
| No budget set | The widget shows the engine's own reason, not a zero |

## What is deliberately not here

- **No local computation.** There is no arithmetic in any of these targets
  beyond formatting a number for display. That is the point of P-1.
- **No auth.** The API has no authentication yet, so neither does this. When
  it arrives, the token belongs in a Keychain group shared with the extensions,
  not in `UserDefaults` — `KiwiConfig` is where that goes.
- **A compiled build.** Everything here is structural: the right files in the
  right targets with the right settings. Whether the Swift compiles is the
  first thing a Mac will tell you.

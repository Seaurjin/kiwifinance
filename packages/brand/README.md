# @kiwi/brand

The product's name, in one file.

```
brand.json          ← the only place the name is typed
src/index.ts        the typed view of it, plus everything derived from it
src/scan.ts         the check that keeps it that way
```

## Renaming the product

1. Edit `packages/brand/brand.json`.
2. `pnpm test`.

That is the whole procedure. If step 2 passes, the rename is complete.

```json
{
  "name": "Kiwi Finance",
  "shortName": "Kiwi",
  "slug": "kiwi-finance",
  "bundleId": "app.kiwi.finance",
  "urlScheme": "kiwi",
  "domain": "kiwi.finance",
  "tagline": "…"
}
```

Everything else is derived: the App Group is `group.<bundleId>`, the share
sheet's id is `<bundleId>.share`, the widget's is `<bundleId>.widget`, and the
MCP server is named after the slug.

### What reads it

| Surface | How |
|---|---|
| iOS display name, bundle id, URL scheme, App Group | `apps/mobile/app.config.js` requires `brand.json` directly |
| The three native targets' Info.plists | the Expo config plugin writes `AppBrandName`, `AppBrandShortName`, `AppBrandURLScheme`, `AppGroupIdentifier` |
| Swift (share sheet, widget, intents) | `KiwiShared/Brand.swift` reads those Info.plist keys |
| Browser tab | a Vite plugin substitutes `%BRAND_TITLE%` in `index.html` |
| Web and iOS screens | `import { BRAND } from '@kiwi/brand'` |
| MCP server name, exported Skills | `mcpServerName`, `BRAND.name` |

### Two things a rename does *not* touch

**Code identifiers.** `KiwiClient`, `KiwiConfig`, `KiwiTools` keep their names:
renaming a class is a refactor, not a product decision, and the scanner
deliberately allows `Kiwi` immediately followed by a capital letter.

**Package names.** `@kiwi/core` and friends are internal and never shown to a
user. Renaming them is a separate, mechanical change.

## Why there is a test for this

`no-hard-coded-name.test.ts` reads every source file the way a rename would
have to, strips comments, and fails if the product word appears as text a
person could read. Without it the config decays the first time someone types
the name into a string because it was quicker — and a year later renaming is a
hundred-file search instead of a two-step procedure.

It is also why **R-6** is a decision rather than a wish: the name stays for now,
and the cost of changing it stays at one edit.

## Swift has no imports

Swift cannot read `brand.json`, so the config plugin copies four values into
each target's Info.plist and `Brand.swift` reads them back. Nothing in Swift
falls back to a literal: a missing key degrades to the bundle's own display
name, or to an empty string. A blank title is a visible bug; a stale hard-coded
name is an invisible one.

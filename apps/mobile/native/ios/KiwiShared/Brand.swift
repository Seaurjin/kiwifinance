//
//  Brand.swift
//  The product's name, on the Swift side.
//
//  Swift cannot import `packages/brand/brand.json`, so the config plugin
//  writes the three values every target needs into each target's Info.plist
//  and this file reads them back. The plugin and the TypeScript side read the
//  same JSON, so there is still exactly one place the name is typed.
//
//  Nothing here falls back to a literal. A missing key degrades to the
//  bundle's own display name, or to an empty string — a blank title is a
//  visible bug, while a stale hard-coded name is an invisible one.
//

import Foundation

public enum Brand {
    /// Keys the Expo config plugin writes into every target's Info.plist.
    private enum Key {
        static let name = "AppBrandName"
        static let shortName = "AppBrandShortName"
        static let urlScheme = "AppBrandURLScheme"
        static let appGroup = "AppGroupIdentifier"
    }

    private static func info(_ key: String) -> String? {
        guard let value = Bundle.main.object(forInfoDictionaryKey: key) as? String,
              !value.isEmpty
        else { return nil }
        return value
    }

    /// The full product name, as shown to a person.
    public static var name: String {
        info(Key.name) ?? info("CFBundleDisplayName") ?? info("CFBundleName") ?? ""
    }

    /// For tight spaces: a widget title, a share sheet's navigation bar.
    public static var shortName: String {
        info(Key.shortName) ?? name
    }

    /// The *app's* bundle id, even when this code runs inside an extension.
    ///
    /// An extension's id is the app's with one component appended, so the
    /// parent is one `dropLast` away. That keeps the App Group derivable
    /// without any target having to be told what the app is called.
    public static var appBundleId: String {
        let id = Bundle.main.bundleIdentifier ?? ""
        guard Bundle.main.bundleURL.pathExtension == "appex" else { return id }
        return id.split(separator: ".").dropLast().joined(separator: ".")
    }

    /// The App Group shared by the app, the share sheet and the widget.
    public static var appGroup: String {
        info(Key.appGroup) ?? "group.\(appBundleId)"
    }

    /// `kiwi://capture`. Nil when no scheme is configured, so a caller shows
    /// nothing rather than a link that goes nowhere.
    public static func deepLink(_ path: String) -> URL? {
        guard let scheme = info(Key.urlScheme) else { return nil }
        return URL(string: "\(scheme)://\(path)")
    }
}

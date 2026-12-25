// The Mac's Remote Access screen shows a QR that encodes a deep link; the
// same link is what the user pastes when the camera route isn't available.
//
//   plaintext: biny://connect?u=<https relay connect URL>
//   encrypted: biny://connect?u=<relay origin>&k=<connect code>&e2e=1

import CryptoKit
import Foundation

struct PairingLink: Equatable, Sendable {
    /// Relay origin (E2E) or the full connect URL (plaintext).
    let target: URL
    let e2e: Bool
    let code: String

    var host: String { target.host ?? target.absoluteString }

    static func parse(_ raw: String) -> PairingLink? {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let components = URLComponents(string: trimmed),
              components.scheme?.lowercased() == "biny" else { return nil }
        let route = components.host ?? components.path.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        guard route == "connect" else { return nil }
        let items = components.queryItems ?? []
        guard let u = items.first(where: { $0.name == "u" })?.value,
              let target = URL(string: u),
              let scheme = target.scheme?.lowercased(),
              scheme == "https" || scheme == "http" else { return nil }
        let e2e = items.first(where: { $0.name == "e2e" })?.value == "1"
        let code = items.first(where: { $0.name == "k" })?.value ?? ""
        return PairingLink(target: target, e2e: e2e && !code.isEmpty, code: code)
    }
}

extension URLComponents {
    /// Puts `rest` (`/c/<token>/…`) under the relay address's own path, as
    /// the desktop dials it: a self-hosted relay behind a reverse proxy at
    /// `https://host/biny-relay` answers there, not at the host's root
    /// (Discord: starryard).
    mutating func setRelayPath(_ rest: String) {
        var base = path
        while base.hasSuffix("/") { base.removeLast() }
        path = base + rest
    }
}

/// One Mac this phone is paired with. The phone can hold several and shows
/// one at a time. The connect code lives in the Keychain; everything else in
/// UserDefaults because it is not secret.
struct Pairing: Equatable, Sendable, Identifiable {
    let id: String
    let link: PairingLink
    let pairedAt: Date
    /// The Mac's own name, learned from /api/health once it answers.
    var name: String?
    /// The computer's own id, learned from /api/health (`deviceId`): the
    /// same computer reached two ways answers with the same one.
    var deviceId: String?
    /// It has no desktop to show, as a server hasn't: Remote Desktop is
    /// left out for it (Discord: Kayphoon). Also from /api/health.
    var noDisplay = false

    /// What the phone calls this Mac: its name, else the host it dials.
    var title: String { name ?? link.host }

    /// Matches the `mac` field of a push notification: the desktop hashes
    /// its connect code the same way (electron/mobile-identity.ts).
    var pushKey: String? {
        guard link.e2e, !link.code.isEmpty else { return nil }
        let digest = SHA256.hash(data: Data(link.code.trimmingCharacters(in: .whitespacesAndNewlines).utf8))
        return String(digest.map { String(format: "%02x", $0) }.joined().prefix(16))
    }

    /// Two links name the same Mac when they dial the same place with the
    /// same code; every relay pairing shares the relay's host.
    func isSameMac(as other: PairingLink) -> Bool {
        link.target == other.target && link.code == other.code
    }

    /// Two pairings reach the same computer: /api/health gave both the same
    /// id, or both carry its connect code (a random secret of one desktop)
    /// through a relay, whatever address the relay was dialled at.
    func isSameComputer(as other: Pairing) -> Bool {
        if let a = deviceId, a == other.deviceId { return true }
        return link.e2e && other.link.e2e && !link.code.isEmpty && link.code == other.link.code
    }
}

/// The saved pairings and which one is on screen.
enum PairingStore {
    private struct Row: Codable {
        let id: String
        let target: String
        let e2e: Bool
        let pairedAt: Date
        var name: String?
        var deviceId: String?
        var noDisplay: Bool?
    }

    private static let listKey = "pairings.v2"
    private static let activeKey = "pairings.active"

    // The single pairing builds up to 1.35 kept.
    private static let legacyTargetKey = "pairing.target"
    private static let legacyE2EKey = "pairing.e2e"
    private static let legacyDateKey = "pairing.date"
    private static let legacyCodeKey = "connectCode"

    private static func codeKey(_ id: String) -> String { "connectCode.\(id)" }

    static func loadAll() -> [Pairing] {
        migrateLegacy()
        return loadRows()
    }

    private static func loadRows() -> [Pairing] {
        rows().compactMap { row in
            guard let target = URL(string: row.target) else { return nil }
            let code = row.e2e ? (Keychain.get(codeKey(row.id)) ?? "") : ""
            if row.e2e && code.isEmpty { return nil }
            return Pairing(id: row.id, link: PairingLink(target: target, e2e: row.e2e, code: code), pairedAt: row.pairedAt, name: row.name, deviceId: row.deviceId, noDisplay: row.noDisplay ?? false)
        }
    }

    static var activeId: String? {
        get { UserDefaults.standard.string(forKey: activeKey) }
        set { UserDefaults.standard.set(newValue, forKey: activeKey) }
    }

    /// Saves a link, reusing the row of a Mac already paired with it.
    static func save(_ link: PairingLink) throws -> Pairing {
        var all = rows()
        let existing = loadAll().first { $0.isSameMac(as: link) }
        let id = existing?.id ?? UUID().uuidString
        if link.e2e {
            try Keychain.set(link.code, for: codeKey(id))
        } else {
            Keychain.remove(codeKey(id))
        }
        let now = Date()
        let row = Row(id: id, target: link.target.absoluteString, e2e: link.e2e, pairedAt: now, name: existing?.name, deviceId: existing?.deviceId, noDisplay: existing?.noDisplay ?? false)
        if let i = all.firstIndex(where: { $0.id == id }) { all[i] = row } else { all.append(row) }
        write(all)
        return Pairing(id: id, link: link, pairedAt: now, name: existing?.name, deviceId: existing?.deviceId, noDisplay: existing?.noDisplay ?? false)
    }

    static func setIdentity(name: String?, deviceId: String?, noDisplay: Bool, for id: String) {
        var all = rows()
        guard let i = all.firstIndex(where: { $0.id == id }),
              all[i].name != name || all[i].deviceId != deviceId || (all[i].noDisplay ?? false) != noDisplay else { return }
        all[i].name = name
        all[i].deviceId = deviceId
        all[i].noDisplay = noDisplay
        write(all)
    }

    /// The pairings to drop so each computer has one row (Discord: Been: one
    /// computer paired over the relay and the LAN showed twice under its
    /// name). The one on screen stays, else the newest.
    static func duplicates(in pairings: [Pairing], active: String?) -> [String] {
        var drop: [String] = []
        var seen = Set<String>()
        for p in pairings where !seen.contains(p.id) {
            let group = pairings.filter { $0.id == p.id || ($0.isSameComputer(as: p) && !seen.contains($0.id)) }
            group.forEach { seen.insert($0.id) }
            guard group.count > 1, let keep = group.first(where: { $0.id == active }) ?? group.max(by: { $0.pairedAt < $1.pairedAt }) else { continue }
            drop += group.filter { $0.id != keep.id }.map(\.id)
        }
        return drop
    }

    static func remove(_ id: String) {
        write(rows().filter { $0.id != id })
        Keychain.remove(codeKey(id))
        if activeId == id { activeId = nil }
    }

    private static func rows() -> [Row] {
        guard let data = UserDefaults.standard.data(forKey: listKey) else { return [] }
        return (try? JSONDecoder().decode([Row].self, from: data)) ?? []
    }

    private static func write(_ rows: [Row]) {
        guard let data = try? JSONEncoder().encode(rows) else { return }
        UserDefaults.standard.set(data, forKey: listKey)
    }

    /// Moves the one pairing an older build saved into the list, once.
    private static func migrateLegacy() {
        let d = UserDefaults.standard
        guard let raw = d.string(forKey: legacyTargetKey) else { return }
        let e2e = d.bool(forKey: legacyE2EKey)
        let code = Keychain.get(legacyCodeKey) ?? ""
        if let target = URL(string: raw), !(e2e && code.isEmpty) {
            if let same = loadRows().first(where: { $0.isSameMac(as: PairingLink(target: target, e2e: e2e, code: code)) }) {
                // Already on the list: only which Mac is on screen carries over.
                activeId = same.id
                clearLegacy(d)
                return
            }
            let id = UUID().uuidString
            do {
                if e2e { try Keychain.set(code, for: codeKey(id)) }
            } catch {
                // Keep the old entry: it is moved on a later launch instead of lost.
                return
            }
            let date = d.object(forKey: legacyDateKey) as? Date ?? Date()
            write(rows() + [Row(id: id, target: raw, e2e: e2e, pairedAt: date, name: nil)])
            activeId = id
        }
        clearLegacy(d)
    }

    private static func clearLegacy(_ d: UserDefaults) {
        d.removeObject(forKey: legacyTargetKey)
        d.removeObject(forKey: legacyE2EKey)
        d.removeObject(forKey: legacyDateKey)
        Keychain.remove(legacyCodeKey)
    }
}

/// The phone's id for one paired Mac, sent as `x-biny-device` on every
/// request and with the push registration. It lives in the Keychain, so a
/// reinstall (which hands out a new APNs token) keeps it and the Mac lists
/// this phone once. It is per Mac: no two Macs can match the phone up.
/// When a Mac removes this phone, the id is dropped too, so scanning that
/// Mac's code again pairs as a new phone instead of staying refused.
enum DeviceIdentity {
    static let header = "x-biny-device"
    /// The phone's name, percent-encoded, for the Mac's list of paired devices.
    static let nameHeader = "x-biny-device-name"

    private static func key(_ link: PairingLink) -> String {
        let digest = SHA256.hash(data: Data("\(link.target.absoluteString)|\(link.code)".utf8))
        return "deviceId." + digest.map { String(format: "%02x", $0) }.joined().prefix(24)
    }

    static func id(for link: PairingLink) -> String {
        let k = key(link)
        if let existing = Keychain.get(k), !existing.isEmpty { return existing }
        let fresh = UUID().uuidString.lowercased()
        try? Keychain.set(fresh, for: k)
        return fresh
    }

    static func forget(_ link: PairingLink) {
        Keychain.remove(key(link))
    }
}

/// What a backend adds to each request on behalf of this phone, and whom
/// it tells when the Mac answers that this phone was removed.
final class BackendIdentity: Sendable {
    let deviceId: String
    let deviceName: String
    let onRevoked: @Sendable () -> Void

    init(deviceId: String, name: String, onRevoked: @escaping @Sendable () -> Void) {
        self.deviceId = deviceId
        deviceName = name.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? "iPhone"
        self.onRevoked = onRevoked
    }

    func headers(_ headers: [String: String]) -> [String: String] {
        var h = headers
        h[DeviceIdentity.header] = deviceId
        h[DeviceIdentity.nameHeader] = deviceName
        return h
    }

    /// The Mac refuses a removed phone with 403 `{"error":"device_revoked"}`.
    func inspect(_ r: HTTPResponse) {
        if r.status == 403, r.json?["error"]?.string == "device_revoked" { onRevoked() }
    }
}

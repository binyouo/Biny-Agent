// The guide in a chat for Biny's browser extension: a turn that needed the
// user's own browser, and stopped because the extension isn't there, gets a
// card under it (BrowserGuideCard.swift). The desktop has the same one
// (desktop-native/internal/app/browser_guide.go), and the rules here are its
// rules. The extension goes into a browser on the computer, so the phone's
// buttons are pressed there (POST /api/chrome-relay/guide).

import Foundation
import Observation
import UIKit

enum BrowserGuide {
    /// What `biny browser` printed, or how things stand now.
    enum Need: String, Sendable {
        case install = "EXTENSION_NOT_INSTALLED"
        /// It is in a browser that isn't open.
        case away = "EXTENSION_AWAY"
        case outdated = "EXTENSION_OUTDATED"
        case ready
    }

    struct Want: Equatable, Sendable {
        let need: Need
        let messageId: String
    }

    /// What the chat's last turn stopped on. The last call that used the
    /// browser since the user's last message decides, so a turn that got
    /// through after all has no card.
    static func want(_ messages: [ChatMessage]) -> Want? {
        for m in messages.reversed() {
            if m.role == .user { return nil }
            for p in m.parts.reversed() {
                switch verdict(p) {
                case .undecided: continue
                case .fine: return nil
                case .stopped(let need): return Want(need: need, messageId: m.id)
                }
            }
        }
        return nil
    }

    private enum Verdict { case undecided, fine, stopped(Need) }

    /// Decided by a finished call that used the user's browser.
    private static func verdict(_ p: Part) -> Verdict {
        guard p.kind == .tool, p.toolCallId != nil, !p.output.isNull || p.errorText?.isEmpty == false else { return .undecided }
        if p.toolName?.hasPrefix("ChromeRelay") == true {
            let gone = "Chrome extension is not connected"
            return p.errorText?.contains(gone) == true || firstString(in: p.output, where: { $0.contains(gone) ? true : nil }) == true ? .stopped(.install) : .fine
        }
        guard firstString(in: p.input, where: { $0.contains("biny browser ") ? true : nil }) == true else { return .undecided }
        if let need = p.errorText.flatMap(line) ?? firstString(in: p.output, where: line) { return .stopped(need) }
        return .fine
    }

    /// A shell's output is {stdout, stderr}, a string, or an agent's list of
    /// content blocks: any string in it.
    private static func firstString<T>(in v: JSONValue, depth: Int = 0, where read: (String) -> T?) -> T? {
        guard depth <= 6 else { return nil }
        switch v {
        case .string(let s): return read(s)
        case .array(let a):
            for e in a { if let t = firstString(in: e, depth: depth + 1, where: read) { return t } }
        case .object(let o):
            for e in o.values { if let t = firstString(in: e, depth: depth + 1, where: read) { return t } }
        default: break
        }
        return nil
    }

    /// The code a line starts with; in the middle of one it is only talk.
    private static func line(_ s: String) -> Need? {
        guard s.contains("EXTENSION_") else { return nil }
        for l in s.split(whereSeparator: \.isNewline) {
            for need in [Need.install, .away, .outdated] where l.hasPrefix(need.rawValue + ": ") { return need }
        }
        return nil
    }

    /// The live status once it is known, the turn's own word until then.
    /// `again`: asked to add it again, though it was seen before.
    static func now(_ need: Need, _ status: BrowserExtensionStatus?, again: Bool) -> Need {
        guard let status else { return need }
        if status.outdated { return .outdated }
        if status.connected { return .ready }
        return status.seen && !again ? .away : .install
    }

    /// "Google Chrome" is Chrome to everyone.
    static func shortName(_ name: String) -> String {
        for maker in ["Google ", "Microsoft "] where name.hasPrefix(maker) { return String(name.dropFirst(maker.count)) }
        return name
    }

    /// The cards put away with Not Now, by message.
    @MainActor
    @Observable
    final class Closed {
        static let shared = Closed()
        private static let key = "browserGuide.closed"
        private static let cap = 50

        private(set) var ids: [String] = UserDefaults.standard.stringArray(forKey: key) ?? []

        func add(_ id: String) {
            guard !ids.contains(id) else { return }
            ids = Array((ids + [id]).suffix(Self.cap))
            UserDefaults.standard.set(ids, forKey: Self.key)
        }
    }
}

/// GET /api/chrome-relay/status.
struct BrowserExtensionStatus: Equatable, Sendable {
    var connected = false
    var outdated = false
    /// It has connected before, so it is in a browser.
    var seen = false
    /// Biny's app is open on the computer and can press the buttons there.
    var desktop = false
    var browser = ""
    var folderError = ""

    init(connected: Bool = false, outdated: Bool = false, seen: Bool = false, desktop: Bool = false, browser: String = "") {
        (self.connected, self.outdated, self.seen, self.desktop, self.browser) = (connected, outdated, seen, desktop, browser)
    }

    init(_ json: JSONValue?) {
        connected = json?["connected"]?.bool ?? false
        outdated = json?["outdated"]?.bool ?? false
        seen = json?["seen"]?.bool ?? false
        desktop = json?["desktop"]?.bool ?? false
        browser = BrowserGuide.shortName(json?["browser"]?.string ?? "")
        folderError = json?["extensionError"]?.string ?? ""
    }
}

/// A browser on the computer the extension can go into, the one used last first.
struct GuideBrowser: Equatable, Identifiable, Sendable {
    let id: String
    let name: String
    /// The extensions page, where it has to be pasted: only macOS opens it.
    var page: String?
}

/// One card's state. It lives with the thread, not with the row: a row
/// scrolled away comes back as it was.
@MainActor
@Observable
final class BrowserGuideModel {
    let messageId: String
    /// What the turn said, until the status is known.
    var need: BrowserGuide.Need
    private(set) var status: BrowserExtensionStatus?
    /// The first answer is in, or isn't coming: the card shows from here on,
    /// so it doesn't change under the reader as it arrives.
    private(set) var settled = false
    private(set) var browsers: [GuideBrowser] = []
    private(set) var noBrowser = false
    /// The computer can't press the buttons: an older Biny, or a server
    /// without the app.
    private(set) var helpless = false
    private(set) var picked: String?
    /// The extensions page is open there.
    private(set) var opened = false
    private(set) var again = false
    /// A button is on its way to the computer.
    private(set) var pressing = false
    private(set) var failure: String?
    /// Counts the times the extension connected while the card was up.
    private(set) var connectedHere = 0
    @ObservationIgnored var entered = false
    @ObservationIgnored private var looks = 0
    private let api: @MainActor () -> BinyAPI?

    init(_ want: BrowserGuide.Want, api: @escaping @MainActor () -> BinyAPI?) {
        messageId = want.messageId
        need = want.need
        self.api = api
    }

    var state: BrowserGuide.Need { BrowserGuide.now(need, status, again: again) }
    var canHelp: Bool { status?.desktop == true && !helpless }

    /// The browser the buttons are about: the one picked, the one the
    /// extension was last in, or the one used last.
    var browser: GuideBrowser? {
        if state == .install { return browsers.first { $0.id == picked } ?? browsers.first }
        return browsers.first { $0.name == status?.browser } ?? browsers.first
    }

    /// Its name, or nil where only "your browser" can be said.
    var browserName: String? {
        if state != .install, let b = status?.browser, !b.isEmpty { return b }
        return browser?.name
    }

    /// Follows the extension while the card is on screen.
    func watch() async {
        while !Task.isCancelled {
            if UIApplication.shared.applicationState == .active { await refresh() }
            let rest = state == .ready ? 15.0 : 2.0
            try? await Task.sleep(for: .seconds(rest))
        }
    }

    func refresh() async {
        guard let api = api() else { return }
        do {
            let s = try await api.browserExtensionStatus()
            if s.desktop, !helpless, browsers.isEmpty, !(s.connected && !s.outdated) {
                // With no browser there is one to come: look now and then.
                if looks % 5 == 0 { await look(api) }
                looks += 1
            }
            let before = state
            if status != s { status = s }
            if settled, before != .ready, state == .ready { connectedHere += 1 }
        } catch is CancellationError {
            return
        } catch {
            // The relay is between connections: the next round asks again.
        }
        if !settled { settled = true }
    }

    private func look(_ api: BinyAPI) async {
        guard let answer = try? await api.pressBrowserGuide("look") else {
            if !Task.isCancelled { helpless = true }
            return
        }
        browsers = answer.browsers
        noBrowser = answer.code == "no_browser"
        // Busy is asked again; anything else won't get better.
        if !answer.ok, !noBrowser, answer.code != "busy" { helpless = true }
    }

    func pick(_ id: String) {
        guard picked != id else { return }
        picked = id
        opened = false
    }

    func addAgain() { again = true }

    /// Opens the extensions page on the computer, the folder over it.
    func openExtensions() async -> Bool {
        let done = await press("extensions")
        if done { opened = true }
        return done
    }

    func openBrowser() async -> Bool { await press("browser") }

    private func press(_ action: String) async -> Bool {
        guard !pressing else { return false }
        guard let api = api() else {
            failure = RelayError.notConnected.localizedDescription
            return false
        }
        pressing = true
        defer { pressing = false }
        failure = nil
        do {
            let answer = try await api.pressBrowserGuide(action, browser: browser?.id)
            if answer.ok { return true }
            failure = answer.error
        } catch {
            failure = error.localizedDescription
        }
        return false
    }

    /// Not Now: the card goes, and the folder on the computer with it.
    func close() {
        BrowserGuide.Closed.shared.add(messageId)
        guard opened, let api = api() else { return }
        Task { _ = try? await api.pressBrowserGuide("close") }
    }
}

struct BrowserGuideAnswer: Sendable {
    let ok: Bool
    let code: String
    let error: String
    let browsers: [GuideBrowser]

    init(_ json: JSONValue?) {
        ok = json?["success"]?.bool ?? false
        code = json?["code"]?.string ?? ""
        error = json?["error"]?.string ?? ""
        browsers = (json?["browsers"]?.array ?? []).compactMap { b in
            guard let id = b["id"]?.string, let name = b["name"]?.string else { return nil }
            return GuideBrowser(id: id, name: name, page: b["page"]?.string)
        }
    }
}

extension BinyAPI {
    func browserExtensionStatus() async throws -> BrowserExtensionStatus {
        BrowserExtensionStatus(try check(await backend.get("/api/chrome-relay/status")).json)
    }

    /// A button of the guide, pressed on the computer: "look" for its
    /// browsers, "extensions" to open the page with the folder over it,
    /// "browser" to start one, "close" to put the folder away.
    func pressBrowserGuide(_ action: String, browser: String? = nil) async throws -> BrowserGuideAnswer {
        var body: [String: JSONValue] = ["action": .string(action)]
        if let browser { body["browser"] = .string(browser) }
        return BrowserGuideAnswer(try check(await backend.post("/api/chrome-relay/guide", json: .object(body))).json)
    }
}

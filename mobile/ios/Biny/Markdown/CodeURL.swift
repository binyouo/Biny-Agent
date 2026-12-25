import Foundation
import MarkdownUI
import os
import SwiftUI

/// Inline code that is wholly an address one would type into a browser
/// opens as a link, its look still code's: an agent writes the LAN address
/// of a server it started as `http://10.0.0.111:8788/` or `my.local:8788`,
/// and having to select and copy it was one step too many. The same rule
/// runs on the desktop (codeurl.go) and Android (CodeUrl.kt); keep the three
/// and their tests together.
///
/// What counts, the whole of the code and nothing else:
///   - http(s)://… with a host: an IP, a port, a path, a query;
///   - host:port[/path], made http://: localhost, an IPv4 address, [an IPv6
///     one], or a name on the LAN (.local, .lan, .internal, .home.arpa,
///     .localhost).
///
/// A plain domain with a port is not taken (app.py:3 reads the same), nor a
/// bind address (0.0.0.0:8788, *:8788), nor code with anything more in it
/// (`curl http://x`). In a command's output, each word is taken that is
/// wholly one, without the punctuation around it.
enum CodeURL {
    private static let web = try! NSRegularExpression(pattern: #"^https?://[^\s/?#]+\S*$"#, options: [.caseInsensitive])
    private static let hostPort = try! NSRegularExpression(
        pattern: #"^(localhost|\d{1,3}(?:\.\d{1,3}){3}|\[[0-9a-f:.]+\]|(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+(?:local|lan|internal|home\.arpa|localhost)):(\d{1,5})((?:[/?#]\S*)?)$"#,
        options: [.caseInsensitive]
    )

    /// The address code that is wholly one opens, or nil.
    static func url(_ code: String) -> URL? {
        let t = code.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !t.isEmpty, t.utf8.count <= 2048, !t.contains(where: \.isNewline) else { return nil }
        let r = NSRange(t.startIndex..., in: t)
        if web.firstMatch(in: t, range: r) != nil {
            guard let u = URL(string: t), let host = u.host, !host.isEmpty else { return nil }
            return u
        }
        guard let m = hostPort.firstMatch(in: t, range: r),
              let hr = Range(m.range(at: 1), in: t), let pr = Range(m.range(at: 2), in: t) else { return nil }
        let host = String(t[hr])
        if host.hasPrefix("[") {
            var a = in6_addr()
            guard inet_pton(AF_INET6, String(host.dropFirst().dropLast()), &a) == 1 else { return nil }
        } else if let c = host.first, c.isASCII, c.isNumber {
            let octets = host.split(separator: ".").compactMap { Int($0) }
            guard octets.count == 4, octets.allSatisfy({ $0 <= 255 }), octets != [0, 0, 0, 0] else { return nil }
        }
        guard let port = Int(t[pr]), (1...65535).contains(port) else { return nil }
        return URL(string: "http://" + t)
    }

    /// The words of `text` that are wholly an address, the brackets, quotes
    /// and sentence punctuation around them left out.
    static func words(in text: String) -> [(range: Range<String.Index>, url: URL)] {
        guard text.contains(":") else { return [] }
        var out: [(Range<String.Index>, URL)] = []
        var i = text.startIndex
        while i < text.endIndex {
            while i < text.endIndex, text[i].isWhitespace { i = text.index(after: i) }
            var j = i
            while j < text.endIndex, !text[j].isWhitespace { j = text.index(after: j) }
            var s = i, e = j
            i = j
            while s < e, "([{<\"'`".contains(text[s]) { s = text.index(after: s) }
            trim: while s < e {
                let c = text[text.index(before: e)]
                let w = text[s..<e]
                switch c {
                case _ where ".,;:!?\"'`>".contains(c): break
                case ")" where w.filter({ $0 == "(" }).count < w.filter({ $0 == ")" }).count: break
                case "]" where w.filter({ $0 == "[" }).count < w.filter({ $0 == "]" }).count: break
                case "}" where w.filter({ $0 == "{" }).count < w.filter({ $0 == "}" }).count: break
                default: break trim
                }
                e = text.index(before: e)
            }
            let w = text[s..<e]
            guard w.count >= 6, w.contains(":"), let u = url(String(w)) else { continue }
            out.append((s..<e, u))
        }
        return out
    }

    // MARK: Markdown

    private static let codeSpan = try! NSRegularExpression(pattern: #"(?<![`\\])(`+)(?!`)([^\n]*?)(?<!`)\1(?!`)"#)

    /// The addresses made links from code, so the code style keeps its look
    /// on them (CodeLinkLook) and leaves a link around code a writer made.
    private static let made = OSAllocatedUnfairLock(initialState: Set<String>())

    static func isMade(_ url: URL) -> Bool { made.withLock { $0.contains(url.absoluteString) } }

    /// Markdown prose with each code span that is wholly an address made a
    /// link around it: ``[`my.local:8788`](<http://my.local:8788>)``. A span
    /// already inside a link is left as it is.
    static func linkCode(_ markdown: String) -> String {
        guard markdown.contains("`"), markdown.contains(":") else { return markdown }
        let ns = markdown as NSString
        var out = ""
        var cursor = 0
        for m in codeSpan.matches(in: markdown, range: NSRange(location: 0, length: ns.length)) {
            let inner = ns.substring(with: m.range(at: 2))
            guard let u = url(inner), !u.absoluteString.contains(where: { "<> ".contains($0) }) else { continue }
            let before = m.range.location > 0 ? ns.substring(with: NSRange(location: m.range.location - 1, length: 1)) : ""
            let after = ns.substring(with: NSRange(location: m.range.location + m.range.length,
                                                   length: min(2, ns.length - m.range.location - m.range.length)))
            if before == "[" || after.hasPrefix("]") { continue }
            made.withLock { _ = $0.insert(u.absoluteString) }
            out += ns.substring(with: NSRange(location: cursor, length: m.range.location - cursor))
            out += "[" + ns.substring(with: m.range) + "](<" + u.absoluteString + ">)"
            cursor = m.range.location + m.range.length
        }
        if cursor == 0 { return markdown }
        out += ns.substring(from: cursor)
        return out
    }

    // MARK: Output

    /// A command's output with its addresses links, in the output's own
    /// colour, a faint underline the only sign: a tap opens them.
    static func linked(_ text: String, color: Color) -> AttributedString {
        var a = AttributedString(text)
        for w in words(in: text) {
            guard let lo = AttributedString.Index(w.range.lowerBound, within: a),
                  let hi = AttributedString.Index(w.range.upperBound, within: a) else { continue }
            a[lo..<hi].link = w.url
            a[lo..<hi].foregroundColor = color
            a[lo..<hi].underlineStyle = Text.LineStyle(pattern: .solid, color: color.opacity(0.45))
        }
        return a
    }
}

/// Inline code made a link (CodeURL.linkCode) keeps code's colour, not the
/// link's accent, with a faint underline to say it can be tapped.
struct CodeLinkLook: TextStyle {
    func _collectAttributes(in attributes: inout AttributeContainer) {
        guard let url = attributes.link, CodeURL.isMade(url) else { return }
        attributes.foregroundColor = Theme.Text.primary
        attributes.underlineStyle = Text.LineStyle(pattern: .solid, color: Theme.Text.secondary.opacity(0.5))
    }
}

/// Selectable text keeps a tap on a link in it for itself (iOS 27: the
/// link never opens, its OpenURLAction is never asked), so a block with a
/// link in it is not selectable: the link opens, and the whole is still a
/// Copy away in its menu. Text without one selects as before.
struct SelectableUnlessLinked: ViewModifier {
    let linked: Bool

    func body(content: Content) -> some View {
        if linked { content } else { content.textSelection(.enabled) }
    }
}

/// A link to the computer's own loopback (localhost:3000) means nothing on
/// the phone: where an agent's computer can open it, it opens there.
struct LoopbackOpensOnComputer: ViewModifier {
    @Environment(\.openOnComputer) private var openOnComputer

    func body(content: Content) -> some View {
        if let openOnComputer {
            content.environment(\.openURL, OpenURLAction { url in
                if ThreadLink.id(url) != nil || ComposeLink.parse(url) != nil { return ThreadLink.open(url) } // the root's action, which this one hides
                guard let host = url.host?.lowercased(),
                      host == "localhost" || host.hasSuffix(".localhost") || host == "::1" || host.hasPrefix("127.") else { return ThreadLink.web(url) }
                openOnComputer(url)
                return .handled
            })
        } else {
            content
        }
    }
}

/// A tapped `biny://thread/<id>` link in a message (a run Biny started, a
/// chat it refers to) opens that chat over the page it was tapped on, so
/// Back and the edge swipe return there. Left to the system it came back
/// through onOpenURL as a chat to land on, which made it the only page over
/// the list: Back went to the list (Discord: Been).
enum ThreadLink {
    static func id(_ url: URL) -> String? {
        guard url.scheme == "biny", url.host == "thread",
              let id = url.pathComponents.dropFirst().first, id != "new" else { return nil }
        return id
    }

    static func open(_ url: URL) -> OpenURLAction.Result {
        if let compose = ComposeLink.parse(url) {
            MainActor.assumeIsolated {
                Haptics.impact(.light)
                AppDelegate.app?.composeLink = compose
            }
            return .handled
        }
        guard let id = id(url) else { return web(url) }
        // A light tap as the chat comes in, so the jump is felt (Discord: Been).
        MainActor.assumeIsolated {
            Haptics.impact(.light)
            AppDelegate.app?.open(threadId: id, push: true)
        }
        return .handled
    }

    /// A web page opens in the app, over the chat it was tapped in, so
    /// reading it and coming back is one swipe; Safari is one tap further,
    /// in the page's own toolbar and in the message's long-press menu
    /// (Discord: EC).
    static func web(_ url: URL) -> OpenURLAction.Result {
        // A file on the computer opens in the file preview (Discord: TheSiren).
        if let path = FileLink.path(url) {
            MainActor.assumeIsolated { FileLink.open(path) }
            return .handled
        }
        guard let scheme = url.scheme?.lowercased(), scheme == "http" || scheme == "https", url.host != nil else { return .systemAction }
        MainActor.assumeIsolated { InAppBrowser.open(url) }
        return .handled
    }
}

/// A reply's `biny://compose?…` or `biny://thread/new` link (turn-prompt.ts,
/// DEEP LINKS): a chat with words waiting in its composer, never sent, for
/// the person to read and send. The phone left both to the system, which
/// handed them back to an app with no route for them, so a reply that
/// drafted the next task into a new chat did nothing on the phone; only the
/// desktop's card worked (Discord: Been). As there: `thread=new` is a new
/// chat, `thread=<id>` that chat, none the chat it was tapped in.
struct ComposeLink: Equatable {
    enum Target: Equatable {
        case new
        case here
        case thread(String)
    }

    let target: Target
    let text: String
    /// Each tap is its own request, the same link tapped twice too.
    let id = UUID()

    static func parse(_ url: URL) -> ComposeLink? {
        guard url.scheme?.lowercased() == "biny" else { return nil }
        let host = url.host?.lowercased()
        let parts = url.pathComponents.filter { $0 != "/" }
        if host == "thread", parts == ["new"] { return ComposeLink(target: .new, text: "") }
        guard host == "compose", parts.isEmpty else { return nil }
        // As Go's url.Query on the desktop: `+` is a space.
        func value(_ name: String) -> String {
            let raw = URLComponents(url: url, resolvingAgainstBaseURL: false)?
                .percentEncodedQueryItems?.first { $0.name == name }?.value ?? ""
            let spaced = raw.replacingOccurrences(of: "+", with: " ")
            return spaced.removingPercentEncoding ?? spaced
        }
        let text = value("text"), thread = value("thread")
        guard text.count <= 4096, thread.count <= 128 else { return nil }
        let target: Target = thread.isEmpty ? .here : thread == "new" ? .new : .thread(thread)
        return ComposeLink(target: target, text: text)
    }
}

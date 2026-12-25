import SwiftUI

/// What a hardware-keyboard command asks the chat list for. Each request
/// is new, so the same key twice is heard twice.
struct KeyRequest: Equatable {
    enum Command: Equatable {
        case newChat, palette, search
        /// The n-th chat in the list, from 0.
        case open(Int)
    }

    let command: Command
    let id = UUID()
}

/// The menu bar on an iPad (and what holding ⌘ lists): New Chat, Go to
/// Chat…, Search, and the first nine chats.
struct BinyCommands: Commands {
    let app: AppModel

    var body: some Commands {
        CommandGroup(replacing: .newItem) {
            Button("New Chat") { app.keyRequest = KeyRequest(command: .newChat) }
                .keyboardShortcut("n")
                .disabled(app.pairing == nil)
        }
        CommandMenu("Go") {
            Button("Go to Chat…") { app.keyRequest = KeyRequest(command: .palette) }
                .keyboardShortcut("k")
            Button("Search Chats") { app.keyRequest = KeyRequest(command: .search) }
                .keyboardShortcut("f")
            Divider()
            let chats = app.recentChats.prefix(9)
            ForEach(Array(chats.enumerated()), id: \.element.id) { i, t in
                Button(t.displayTitle) { app.keyRequest = KeyRequest(command: .open(i)) }
                    .keyboardShortcut(KeyEquivalent(Character(String(i + 1))))
            }
        }
    }
}

extension AppModel {
    /// The list's own order with nothing searched: newest first, without
    /// the chats Biny ran in the background or put off until later.
    var recentChats: [ChatThread] {
        let later = ThreadLater.decode(Stored.string(MacScope.active("threads.later")) ?? "").filter { $0.value > .now }
        let personal = PersonalThread.stored(for: pairing?.id)
        return threads.filter { t in
            t.id != personal && later[t.id] == nil && !(t.isBackgroundRun && !isFavorited(t) && t.sidebarPinSlot == nil)
        }
    }
}

/// ⌘K: jump to any chat or start one, from the keyboard. A field over a
/// short list; ↑↓ pick, Return opens, Esc closes.
struct ChatPalette: View {
    let chats: [ChatThread]
    let project: (ChatThread) -> String?
    let onOpen: (String) -> Void
    let onNewChat: () -> Void
    let onClose: () -> Void

    @State private var query = ""
    @State private var selection = 0
    @FocusState private var focused: Bool

    private enum Item: Identifiable {
        case newChat
        case chat(ChatThread, shortcut: Int?)

        var id: String {
            switch self {
            case .newChat: "new"
            case .chat(let t, _): t.id
            }
        }
    }

    private var items: [Item] {
        let q = query.trimmingCharacters(in: .whitespaces)
        if q.isEmpty {
            return [.newChat] + chats.prefix(9).enumerated().map { .chat($1, shortcut: $0 + 1) }
        }
        let hits = chats.filter { t in
            t.displayTitle.localizedCaseInsensitiveContains(q) || (project(t)?.localizedCaseInsensitiveContains(q) ?? false)
        }
        let new = String(localized: "New Chat").localizedCaseInsensitiveContains(q) ? [Item.newChat] : []
        return new + hits.prefix(12).map { .chat($0, shortcut: nil) }
    }

    var body: some View {
        let items = items
        VStack(spacing: 0) {
            HStack(spacing: 10) {
                Image(systemName: "magnifyingglass")
                    .font(.system(size: 17, weight: .medium))
                    .foregroundStyle(Theme.Text.secondary)
                TextField("Go to a chat", text: $query)
                    .font(.title3)
                    .textFieldStyle(.plain)
                    .focused($focused)
                    .submitLabel(.go)
                    .onSubmit { pick(items) }
                    .accessibilityIdentifier("paletteField")
            }
            .padding(.horizontal, 18)
            .frame(height: 56)
            Divider().opacity(0.6)
            if items.isEmpty {
                Text("No chats match")
                    .font(.subheadline)
                    .foregroundStyle(Theme.Text.secondary)
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 22)
            } else {
                ScrollViewReader { proxy in
                    ScrollView {
                        VStack(spacing: 2) {
                            ForEach(Array(items.enumerated()), id: \.element.id) { i, item in
                                if i == 1, case .chat = item, query.isEmpty {
                                    Text("Recent")
                                        .font(.footnote.weight(.semibold))
                                        .foregroundStyle(Theme.Text.secondary)
                                        .frame(maxWidth: .infinity, alignment: .leading)
                                        .padding(.horizontal, 12)
                                        .padding(.top, 10)
                                        .padding(.bottom, 4)
                                }
                                row(item, selected: i == selection)
                                    .id(item.id)
                                    .onTapGesture { selection = i; pick(items) }
                            }
                        }
                        .padding(8)
                    }
                    .scrollBounceBehavior(.basedOnSize)
                    .onChange(of: selection) { _, i in
                        guard items.indices.contains(i) else { return }
                        proxy.scrollTo(items[i].id)
                    }
                }
                .frame(maxHeight: 420)
                .fixedSize(horizontal: false, vertical: true)
            }
        }
        .frame(maxWidth: 560)
        .modifier(FloatingChrome(shape: RoundedRectangle(cornerRadius: 24, style: .continuous), interactive: false))
        .shadow(color: Theme.shade(0.18), radius: 30, y: 12)
        .onKeyPress(.downArrow) { move(1, items.count); return .handled }
        .onKeyPress(.upArrow) { move(-1, items.count); return .handled }
        .onKeyPress(.escape) { onClose(); return .handled }
        .onChange(of: query) { _, _ in selection = 0 }
        .onAppear { focused = true }
    }

    private func move(_ by: Int, _ count: Int) {
        guard count > 0 else { return }
        selection = (selection + by + count) % count
    }

    private func pick(_ items: [Item]) {
        guard items.indices.contains(selection) else { return }
        switch items[selection] {
        case .newChat: onNewChat()
        case .chat(let t, _): onOpen(t.id)
        }
    }

    @ViewBuilder
    private func row(_ item: Item, selected: Bool) -> some View {
        HStack(spacing: 12) {
            switch item {
            case .newChat:
                Image(systemName: "square.and.pencil")
                    .font(.system(size: 16, weight: .medium))
                    .foregroundStyle(Theme.accent)
                    .frame(width: 22)
                Text("New Chat").font(.body.weight(.medium))
                Spacer(minLength: 8)
                KeyHint("⌘N")
            case .chat(let t, let shortcut):
                Image(systemName: t.isGenerating ? "ellipsis.bubble" : "bubble.left")
                    .font(.system(size: 15, weight: .regular))
                    .foregroundStyle(t.isGenerating ? Theme.accent : Theme.Text.secondary)
                    .frame(width: 22)
                VStack(alignment: .leading, spacing: 1) {
                    Text(t.displayTitle).font(.body).lineLimit(1)
                    if let p = project(t) {
                        Text(p).font(.footnote).foregroundStyle(Theme.Text.secondary).lineLimit(1)
                    }
                }
                Spacer(minLength: 8)
                if let shortcut { KeyHint("⌘\(shortcut)") }
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 9)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background {
            if selected {
                RoundedRectangle(cornerRadius: 12, style: .continuous).fill(Theme.Surface.composer)
            }
        }
        .contentShape(Rectangle())
    }
}

/// A key's name, set quiet on the right of a row.
private struct KeyHint: View {
    let keys: String
    init(_ keys: String) { self.keys = keys }

    var body: some View {
        Text(keys)
            .font(.subheadline.monospacedDigit())
            .foregroundStyle(Theme.Text.tertiary)
    }
}

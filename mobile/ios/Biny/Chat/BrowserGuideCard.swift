import SwiftUI

/// The guide under a turn that needed the user's browser: what will happen,
/// in a picture, then the steps, with the buttons pressed on the computer
/// and its screen a tap away for the two that take a hand there. It sees by
/// itself when the extension connects, and lets the chat go on.
struct BrowserGuideCard: View {
    let guide: BrowserGuideModel
    let model: ThreadModel
    let openScreen: () -> Void
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var shown = false

    var body: some View {
        Group {
            if guide.settled {
                card
                    .opacity(shown ? 1 : 0)
                    .offset(y: shown || reduceMotion ? 0 : 6)
                    .onAppear {
                        guard !shown else { return }
                        if guide.entered { shown = true; return }
                        guide.entered = true
                        withAnimation(.timingCurve(0.23, 1, 0.32, 1, duration: 0.26)) { shown = true }
                    }
            } else {
                Color.clear.frame(height: 1)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, Theme.Spacing.gutter)
        .task { await guide.watch() }
        .onChange(of: guide.connectedHere) { Haptics.notify(.success) }
    }

    private var state: BrowserGuide.Need { guide.state }

    private var card: some View {
        VStack(alignment: .leading, spacing: 0) {
            BrowserGuidePicture(live: state == .ready)
            VStack(alignment: .leading, spacing: 0) {
                heading
                if state == .install {
                    if guide.canHelp { steps } else { elsewhere }
                }
                if guide.opened, state != .ready, guide.canHelp { screenButton.padding(.top, 14).padding(.leading, state == .install ? 32 : 0) }
                if let f = guide.failure ?? folderError {
                    Text(f).font(.footnote).foregroundStyle(Theme.Text.destructive).padding(.top, 10)
                }
            }
            .padding(.horizontal, 16)
            .padding(.top, 14)
            .padding(.bottom, 14)
            Rectangle().fill(Theme.Palette.line2).frame(height: 0.5)
            footer
        }
        .background(Theme.Palette.card)
        .clipShape(RoundedRectangle(cornerRadius: 16, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 16, style: .continuous).strokeBorder(Theme.Palette.border, lineWidth: 0.5))
        .frame(maxWidth: 468)
        .animation(reduceMotion ? nil : Motion.snappy, value: guide.opened)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("browserGuideCard")
    }

    private var folderError: String? {
        guard state == .install, guide.canHelp, let e = guide.status?.folderError, !e.isEmpty else { return nil }
        return e
    }

    // MARK: words

    private var name: String { guide.browserName ?? String(localized: "your browser") }

    @ViewBuilder private var heading: some View {
        HStack(spacing: 8) {
            if state == .ready {
                GuideDot(number: nil).transition(.opacity)
            }
            title.font(.callout.weight(.semibold)).foregroundStyle(Theme.Text.primary).fixedSize(horizontal: false, vertical: true)
        }
        if let text {
            text.font(.footnote).foregroundStyle(Theme.Text.secondary).fixedSize(horizontal: false, vertical: true).padding(.top, 3)
        }
    }

    private var title: Text {
        switch state {
        case .install: Text("Let Biny use your browser")
        case .away: Text("Open \(name) to go on")
        case .outdated: Text("Reload the extension once")
        case .ready: Text("Connected to \(name)")
        }
    }

    private var text: Text? {
        switch state {
        case .install: Text("Add its extension on your computer, once. Biny works in a tab group of its own and leaves your tabs alone.")
        case .away: Text("Biny's extension is in it and connects by itself.")
        case .outdated: Text("Press the reload button on Biny's card. After that it updates by itself.")
        case .ready: nil
        }
    }

    private var elsewhere: some View {
        Text("Open this chat in Biny on your computer: the steps and the folder are there.")
            .font(.subheadline).foregroundStyle(Theme.Text.primary).fixedSize(horizontal: false, vertical: true).padding(.top, 12)
    }

    // MARK: steps

    private var steps: some View {
        VStack(alignment: .leading, spacing: 10) {
            if guide.noBrowser {
                step(1, Text("Get Chrome on your computer, or another browser built on it")) {}
            } else {
                if let page = guide.browser?.page {
                    // The address stays in one piece, so the button goes under it.
                    step(1, done: guide.opened, Text("Paste \(page) into the address bar")) {}
                    openButton(filled: !guide.opened).padding(.leading, 32)
                } else {
                    step(1, done: guide.opened, Text("Open the extensions page")) { openButton(filled: !guide.opened) }
                }
                if guide.browsers.count > 1 { picker }
            }
            step(2, Text("Turn on Developer mode, top right")) { switchPicture }
            step(3, Text("Drag the floating folder onto that page")) {
                Image(systemName: "folder").font(.system(size: 17)).foregroundStyle(Theme.Text.secondary).frame(width: 28).accessibilityHidden(true)
            }
        }
        .padding(.top, 14)
    }

    private func step(_ n: Int, done: Bool = false, _ label: Text, @ViewBuilder right: () -> some View) -> some View {
        HStack(spacing: 10) {
            GuideDot(number: done ? nil : n)
            label.font(.subheadline).foregroundStyle(Theme.Text.primary).fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
            right()
        }
        .frame(minHeight: 32)
    }

    private var picker: some View {
        ScrollView(.horizontal) {
            HStack(spacing: 6) {
                ForEach(guide.browsers) { b in
                    let on = b.id == guide.browser?.id
                    Button {
                        Haptics.selection()
                        guide.pick(b.id)
                    } label: {
                        Text(b.name).font(.footnote.weight(on ? .semibold : .regular))
                            .foregroundStyle(on ? Theme.Text.primary : Theme.Text.secondary)
                            .padding(.horizontal, 11).frame(height: 30)
                            .background(Theme.Text.primary.opacity(on ? 0.08 : 0), in: Capsule())
                            .overlay(Capsule().strokeBorder(Theme.Palette.border, lineWidth: on ? 0 : 0.5))
                            .contentShape(Capsule())
                    }
                    .buttonStyle(.pressable)
                    .accessibilityAddTraits(on ? .isSelected : [])
                }
            }
        }
        .scrollIndicators(.hidden)
        .scrollBounceBehavior(.basedOnSize, axes: .horizontal)
        .padding(.leading, 32)
    }

    private var switchPicture: some View {
        Capsule().fill(Theme.Text.primary).frame(width: 28, height: 16)
            .overlay(alignment: .trailing) { Circle().fill(Theme.Palette.card).frame(width: 12, height: 12).padding(.trailing, 2) }
            .accessibilityHidden(true)
    }

    // MARK: buttons

    @ViewBuilder private func openButton(filled: Bool) -> some View {
        if let b = guide.browser {
            Button {
                Haptics.impact(.light)
                Task { if await !guide.openExtensions() { Haptics.notify(.error) } }
            } label: {
                GuideButtonLabel(b.page == nil ? Text("Open in \(b.name)") : Text("Copy and Open \(b.name)"), filled: filled, busy: guide.pressing)
            }
            .buttonStyle(.pressable)
            .disabled(guide.pressing)
            .accessibilityIdentifier("browserGuideOpen")
        }
    }

    /// The two steps left take a hand on the computer; this is one.
    private var screenButton: some View {
        Button {
            Haptics.impact(.light)
            openScreen()
        } label: {
            GuideButtonLabel(Text("Control the computer from here"), icon: "display", filled: false)
        }
        .buttonStyle(.pressable)
        .accessibilityIdentifier("browserGuideScreen")
        .transition(.opacity)
    }

    private var footer: some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: 14) { left; Spacer(minLength: 0); actions }
            VStack(alignment: .leading, spacing: 4) {
                left.padding(.top, 6)
                HStack(spacing: 14) { Spacer(minLength: 0); actions }
            }
        }
        .frame(minHeight: 36)
        .padding(.horizontal, 16)
        .padding(.vertical, 6)
    }

    @ViewBuilder private var left: some View {
        if state == .away, guide.canHelp {
            quiet("Add It Again", id: "browserGuideAgain") { guide.addAgain() }
        } else if state != .ready, state != .outdated || guide.opened || !guide.canHelp {
            HStack(spacing: 7) {
                ProgressView().controlSize(.mini)
                Text("Waiting for the extension…").font(.footnote).foregroundStyle(Theme.Text.secondary).fixedSize()
            }
        }
    }

    @ViewBuilder private var actions: some View {
        quiet("Not Now", id: "browserGuideNotNow") { guide.close() }
        if state == .ready, !model.isGenerating {
            Button {
                Haptics.impact(.light)
                Task { await model.send(text: String(localized: "The browser extension is connected now. Please go on."), files: []) }
            } label: {
                GuideButtonLabel(Text("Continue"), filled: true)
            }
            .buttonStyle(.pressable)
            .accessibilityIdentifier("browserGuideContinue")
        } else if state == .away, guide.canHelp, guide.browser != nil {
            Button {
                Haptics.impact(.light)
                Task { if await !guide.openBrowser() { Haptics.notify(.error) } }
            } label: {
                GuideButtonLabel(Text("Open"), filled: true, busy: guide.pressing)
            }
            .buttonStyle(.pressable)
            .disabled(guide.pressing)
            .accessibilityIdentifier("browserGuideStart")
        } else if state == .outdated, guide.canHelp {
            openButton(filled: !guide.opened)
        }
    }

    private func quiet(_ title: LocalizedStringKey, id: String, _ act: @escaping () -> Void) -> some View {
        Button {
            Haptics.selection()
            act()
        } label: {
            Text(title).font(.subheadline).foregroundStyle(Theme.Text.secondary).fixedSize().frame(height: 36).contentShape(Rectangle())
        }
        .buttonStyle(.pressable)
        .accessibilityIdentifier(id)
    }
}

private struct GuideButtonLabel: View {
    let title: Text
    var icon: String?
    let filled: Bool
    var busy = false

    init(_ title: Text, icon: String? = nil, filled: Bool, busy: Bool = false) {
        (self.title, self.icon, self.filled, self.busy) = (title, icon, filled, busy)
    }

    var body: some View {
        HStack(spacing: 6) {
            if let icon { Image(systemName: icon).font(.footnote) }
            title.lineLimit(1)
        }
        .font(.footnote.weight(.semibold))
        .foregroundStyle(filled ? Theme.Surface.background : Theme.Text.primary)
        .opacity(busy ? 0.5 : 1)
        .padding(.horizontal, 13)
        .frame(height: 32)
        .background(filled ? AnyShapeStyle(Theme.Text.primary) : AnyShapeStyle(.clear), in: Capsule())
        .overlay(Capsule().strokeBorder(Theme.Palette.border, lineWidth: filled ? 0 : 1))
        .fixedSize()
        .contentShape(Capsule())
    }
}

/// A step's number, or its check once done.
private struct GuideDot: View {
    let number: Int?

    var body: some View {
        ZStack {
            if let number {
                Circle().strokeBorder(Theme.Palette.border, lineWidth: 1)
                Text(verbatim: "\(number)").font(.system(size: 12, weight: .medium).monospacedDigit()).foregroundStyle(Theme.Text.secondary)
            } else {
                Circle().fill(Theme.Text.primary)
                Image(systemName: "checkmark").font(.system(size: 10, weight: .bold)).foregroundStyle(Theme.Palette.card)
            }
        }
        .frame(width: 22, height: 22)
        .accessibilityHidden(number != nil)
        .accessibilityLabel(Text("Done"))
    }
}

/// What will happen, without a word of explanation: the user's own tab
/// stays in front, Biny's sit in a group behind it. The group is a sketch
/// until the extension is there.
private struct BrowserGuidePicture: View {
    let live: Bool
    private let ink = Theme.Text.primary

    var body: some View {
        VStack(spacing: 0) {
            Spacer(minLength: 0)
            window.frame(maxWidth: 316).padding(.horizontal, 20)
        }
        .frame(maxWidth: .infinity)
        .frame(height: 96)
        .background(Theme.Palette.muted.opacity(0.5))
        .overlay(alignment: .bottom) { Rectangle().fill(Theme.Palette.line2).frame(height: 0.5) }
        .accessibilityHidden(true)
    }

    private var window: some View {
        let shape = UnevenRoundedRectangle(topLeadingRadius: 10, topTrailingRadius: 10, style: .continuous)
        return VStack(alignment: .leading, spacing: 0) {
            HStack(alignment: .bottom, spacing: 5) {
                HStack(spacing: 4) {
                    ForEach(0..<3, id: \.self) { _ in Circle().fill(ink.opacity(0.16)).frame(width: 5.5, height: 5.5) }
                }
                .padding(.trailing, 5).padding(.bottom, 9)
                HStack(spacing: 6) {
                    Circle().fill(ink.opacity(0.28)).frame(width: 8, height: 8)
                    Text("Your tab").font(.system(size: 10.5)).foregroundStyle(ink).lineLimit(1).fixedSize()
                }
                .padding(.leading, 9).padding(.trailing, 11).frame(height: 23)
                .background(Theme.Palette.card, in: UnevenRoundedRectangle(topLeadingRadius: 7, topTrailingRadius: 7, style: .continuous))
                HStack(spacing: 5) {
                    Text(verbatim: "Biny").font(.system(size: 9.5, weight: .semibold)).foregroundStyle(Theme.Palette.card)
                        .padding(.horizontal, 6).padding(.vertical, 2)
                        .background(ink, in: RoundedRectangle(cornerRadius: 5, style: .continuous))
                        .fixedSize()
                    ForEach(0..<2, id: \.self) { _ in tab }
                }
                .padding(.leading, 5).frame(height: 23).padding(.bottom, 0)
                .opacity(live ? 1 : 0.42)
                .animation(.timingCurve(0.23, 1, 0.32, 1, duration: 0.28), value: live)
                Spacer(minLength: 0)
            }
            .padding(.horizontal, 10)
            .frame(height: 29, alignment: .bottom)
            .background(Theme.Palette.muted)
            VStack(alignment: .leading, spacing: 7) {
                Capsule().fill(ink.opacity(0.16)).frame(width: 118, height: 5)
                Capsule().fill(ink.opacity(0.08)).frame(width: 226, height: 4)
                Capsule().fill(ink.opacity(0.08)).frame(width: 184, height: 4)
            }
            .padding(.horizontal, 16).padding(.top, 12)
            Spacer(minLength: 0)
        }
        .frame(height: 76)
        .background(Theme.Palette.card)
        .clipShape(shape)
        .overlay(shape.strokeBorder(Theme.Palette.border, lineWidth: 0.5))
    }

    private var tab: some View {
        VStack(spacing: 0) {
            HStack(spacing: 5) {
                Circle().fill(ink.opacity(0.25)).frame(width: 6, height: 6)
                Capsule().fill(ink.opacity(0.16)).frame(height: 3)
            }
            .padding(.horizontal, 4).frame(height: 14)
            Spacer(minLength: 0)
            Capsule().fill(ink.opacity(0.75)).frame(height: 1.5)
        }
        .frame(width: 46, height: 17)
    }
}

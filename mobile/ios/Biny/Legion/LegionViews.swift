// What a chat shows of its legion operation (docs/legion.md, "The battle"):
// the squad bar over the composer, and the battle sheet it opens (the hex
// board, each member at work, the questions waiting on the person, Pause,
// and the briefing's Go). Monochrome and hairlines: the accent only for
// what waits on the person.

import SwiftUI

// MARK: - Bar

/// `⬡ Payments  Round 2 ……… ●1 ●3  $4.20 / $20  ⌃`, over the composer.
struct LegionBar: View {
    let view: LegionOpView
    let open: () -> Void

    var body: some View {
        HStack(spacing: 8) {
            Image(systemName: "hexagon")
                .font(.footnote.weight(.semibold))
                .foregroundStyle(Theme.Text.secondary)
            Text(view.squadName.isEmpty ? String(localized: "legion.squad", defaultValue: "Squad") : view.squadName)
                .font(.footnote.weight(.semibold))
                .foregroundStyle(Theme.Text.primary)
                .lineLimit(1)
            HStack(spacing: 3) {
                if view.paused { Image(systemName: "pause.fill").imageScale(.small) }
                Text(Legion.phase(view))
                    .contentTransition(.numericText())
            }
            .font(.footnote)
            .foregroundStyle(Theme.Text.secondary)
            .lineLimit(1)
            .fixedSize()
            Spacer(minLength: 4)
            if view.needsYou > 0 {
                count(view.needsYou, state: .needsYou)
                    .transition(.opacity)
            }
            if view.working > 0 {
                count(view.working, state: .working)
                    .transition(.opacity)
            }
            Text(Legion.spend(view))
                .font(.caption.monospacedDigit())
                .foregroundStyle(Theme.Text.secondary)
                .lineLimit(1)
                .fixedSize()
                .contentTransition(.numericText())
            Image(systemName: "chevron.up")
                .font(.caption2.weight(.semibold))
                .foregroundStyle(Theme.Text.tertiary)
        }
        .padding(.leading, 13)
        .padding(.trailing, 14)
        .frame(height: 38)
        .floatingChrome(Capsule(), interactive: false)
        // The dots breathe every frame; inside a Button's label that churn
        // can cancel the press (as LeadStrip found), so the tap is the bar's own.
        .contentShape(Capsule())
        .onTapGesture {
            Haptics.selection()
            open()
        }
        .animation(Lead.enter, value: view.needsYou)
        .animation(Lead.enter, value: view.working)
        .animation(Lead.enter, value: view.paused)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Legion.summary(view))
        .accessibilityAddTraits(.isButton)
        .accessibilityHint(String(localized: "legion.open", defaultValue: "Shows the battle"))
        .accessibilityAction { open() }
        .accessibilityIdentifier("legionBar")
    }

    private func count(_ n: Int, state: LeadState) -> some View {
        HStack(spacing: 2) {
            LeadDot(state: state, size: 6)
            Text("\(n)")
                .font(.caption.monospacedDigit().weight(state == .needsYou ? .semibold : .regular))
                .foregroundStyle(state == .needsYou ? Theme.accent : Theme.Text.secondary)
                .contentTransition(.numericText())
        }
        .fixedSize()
    }
}

// MARK: - Board

/// The project's folders as hex regions: a region taken is filled in its
/// owner's grey, one at work is dashed (its share taken filled faintly),
/// one the scout hasn't read is hatched.
struct LegionBoard: View {
    let view: LegionOpView

    var body: some View {
        Canvas { ctx, size in
            draw(&ctx, size)
        }
        .accessibilityElement()
        .accessibilityLabel(accessibility)
    }

    /// Greys by owner, in the members' order: different enough side by side.
    private static let tints: [Double] = [0.62, 0.36, 0.5, 0.24, 0.44, 0.3]

    private func tint(_ owner: String?) -> Double {
        guard let owner, let i = view.members.firstIndex(where: { $0.callsign == owner }) else { return 0.3 }
        return Self.tints[i % Self.tints.count]
    }

    private static let root3 = 3.0.squareRoot()

    /// A cell's centre in units of the hex's radius (pointy top).
    private static func centre(_ c: LegionCell) -> CGPoint {
        CGPoint(x: root3 * (Double(c.q) + Double(c.r) / 2), y: 1.5 * Double(c.r))
    }

    private static func hex(at p: CGPoint, radius: CGFloat) -> Path {
        var path = Path()
        for i in 0..<6 {
            let a = (Double(i) * 60 - 30) * .pi / 180
            let v = CGPoint(x: p.x + radius * cos(a), y: p.y + radius * sin(a))
            if i == 0 { path.move(to: v) } else { path.addLine(to: v) }
        }
        path.closeSubpath()
        return path
    }

    private func draw(_ ctx: inout GraphicsContext, _ size: CGSize) {
        let all = view.regions.flatMap(\.cells).map(Self.centre)
        guard !all.isEmpty else { return }
        let halfRoot3 = CGFloat(Self.root3 / 2)
        let minX = all.map(\.x).min()! - halfRoot3, maxX = all.map(\.x).max()! + halfRoot3
        let minY = all.map(\.y).min()! - 1, maxY = all.map(\.y).max()! + 1
        let unit = min(size.width / max(maxX - minX, 1), size.height / max(maxY - minY, 1), 20)
        let ox = (size.width - (maxX - minX) * unit) / 2 - minX * unit
        let oy = (size.height - (maxY - minY) * unit) / 2 - minY * unit
        let radius = unit * 0.9
        let ink = Theme.Text.primary
        let hairline = Theme.Surface.separator

        for region in view.regions {
            let t = tint(region.owner)
            // The share taken, the cells nearest the region's first.
            let filled = region.state == .taken ? region.cells.count : Int((region.progress * Double(region.cells.count)).rounded())
            for (i, cell) in region.cells.enumerated() {
                let c = Self.centre(cell)
                let path = Self.hex(at: CGPoint(x: ox + c.x * unit, y: oy + c.y * unit), radius: radius)
                switch region.state {
                case .taken:
                    ctx.fill(path, with: .color(ink.opacity(t)))
                case .active, .conflict:
                    if i < filled { ctx.fill(path, with: .color(ink.opacity(t * 0.55))) }
                    ctx.stroke(path, with: .color(ink.opacity(region.state == .conflict ? 0.85 : 0.6)),
                               style: StrokeStyle(lineWidth: region.state == .conflict ? 1.3 : 1, dash: [2.5, 2]))
                case .idle:
                    if region.scouted {
                        ctx.fill(path, with: .color(ink.opacity(0.05)))
                    }
                    ctx.stroke(path, with: .color(hairline), lineWidth: 0.6)
                }
                if !region.scouted {
                    ctx.drawLayer { layer in
                        layer.clip(to: path)
                        var lines = Path()
                        let r = c.applying(.init(scaleX: unit, y: unit))
                        let x0 = ox + r.x - radius, y0 = oy + r.y - radius
                        var k: CGFloat = -radius * 2
                        while k < radius * 2 {
                            lines.move(to: CGPoint(x: x0 + k, y: y0 + radius * 2))
                            lines.addLine(to: CGPoint(x: x0 + k + radius * 2, y: y0))
                            k += 3.5
                        }
                        layer.stroke(lines, with: .color(ink.opacity(0.22)), lineWidth: 0.5)
                    }
                }
            }
        }
    }

    private var accessibility: String {
        let taken = view.regions.filter { $0.state == .taken }.count
        return String(localized: "legion.board", defaultValue: "Board: \(taken) of \(view.regions.count) folders taken")
    }
}

// MARK: - Sheet

struct LegionSheet: View {
    let model: LegionModel
    /// Opens a member's conversation; the sheet goes first.
    let open: (LegionMember) -> Void
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            Group {
                if let v = model.view {
                    content(v)
                } else {
                    ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
                }
            }
            .background(Theme.Surface.background)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                if let v = model.view, v.isActive, !v.isBriefing {
                    ToolbarItem(placement: .cancellationAction) {
                        Button(v.paused ? Legion.resume : Legion.pause) {
                            Haptics.selection()
                            Task { await model.setPaused(!v.paused) }
                        }
                        .disabled(model.sending == "pause")
                        .accessibilityIdentifier("legionPause")
                    }
                }
                ToolbarItem(placement: .principal) {
                    if let v = model.view {
                        VStack(spacing: 1) {
                            Text(v.squadName.isEmpty ? String(localized: "legion.squad", defaultValue: "Squad") : v.squadName)
                                .font(.subheadline.weight(.semibold))
                                .foregroundStyle(Theme.Text.primary)
                            Text("\(Legion.phase(v)) · \(Legion.spend(v))")
                                .font(.caption.monospacedDigit())
                                .foregroundStyle(Theme.Text.secondary)
                                .contentTransition(.numericText())
                        }
                        .lineLimit(1)
                    }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(String(localized: "Done")) { dismiss() }
                }
            }
            .alert(Legion.failed, isPresented: Binding(get: { model.error != nil }, set: { if !$0 { model.error = nil } })) {
                Button(String(localized: "OK"), role: .cancel) { model.error = nil }
            } message: {
                Text(model.error ?? "")
            }
        }
        .tint(Theme.Text.primary)
        .animation(Lead.enter, value: model.view)
    }

    private func content(_ v: LegionOpView) -> some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                if !v.task.isEmpty {
                    Text(v.task.split(separator: "\n").first.map(String.init) ?? v.task)
                        .font(.footnote)
                        .foregroundStyle(Theme.Text.secondary)
                        .lineLimit(3)
                        .padding(.horizontal, 20)
                        .padding(.top, 8)
                }
                if !v.regions.isEmpty {
                    LegionBoard(view: v)
                        .frame(height: 164)
                        .frame(maxWidth: .infinity)
                        .padding(.horizontal, 20)
                        .padding(.vertical, 14)
                }
                ForEach(v.commandAsks) { ask in
                    LegionAskBlock(ask: ask, model: model, openConversation: nil)
                        .padding(.horizontal, 20)
                        .padding(.bottom, 12)
                }
                if v.isBriefing {
                    briefing(v)
                    hairline
                }
                ForEach(v.members) { m in
                    if m.id != v.members.first?.id || v.isBriefing { hairline }
                    LegionMemberRow(member: m, progress: v.progress[m.callsign] ?? 0, ask: v.openAsk(for: m.callsign), model: model) {
                        open(m)
                    }
                }
            }
            .padding(.bottom, 24)
        }
        .scrollBounceBehavior(.basedOnSize)
    }

    private var hairline: some View {
        Rectangle().fill(Theme.Surface.separator).frame(height: 1 / 3)
            .padding(.leading, 20)
    }

    // MARK: Briefing

    private func briefing(_ v: LegionOpView) -> some View {
        VStack(alignment: .leading, spacing: 16) {
            if v.rounds.isEmpty {
                HStack(spacing: 8) {
                    ProgressView().controlSize(.small)
                    Text(Legion.scouting)
                        .font(.footnote)
                        .foregroundStyle(Theme.Text.secondary)
                }
            }
            ForEach(Array(v.rounds.enumerated()), id: \.offset) { i, round in
                VStack(alignment: .leading, spacing: 6) {
                    HStack(alignment: .firstTextBaseline, spacing: 6) {
                        Text(Legion.round(i + 1))
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(Theme.Text.secondary)
                        Text(round.title)
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(Theme.Text.primary)
                            .lineLimit(2)
                    }
                    ForEach(Array(round.tasks.enumerated()), id: \.offset) { _, t in
                        HStack(alignment: .firstTextBaseline, spacing: 8) {
                            Text(Legion.callsign(t.callsign))
                                .font(.footnote.weight(.medium))
                                .foregroundStyle(Theme.Text.primary)
                                .frame(minWidth: 56, alignment: .leading)
                            Text(t.what)
                                .font(.footnote)
                                .foregroundStyle(Theme.Text.secondary)
                                .lineLimit(2)
                            Spacer(minLength: 0)
                            if let est = t.est {
                                Text(Legion.minutes(est))
                                    .font(.caption.monospacedDigit())
                                    .foregroundStyle(Theme.Text.tertiary)
                            }
                        }
                    }
                }
            }
            Button {
                Haptics.impact(.light)
                Task { await model.go() }
            } label: {
                ZStack {
                    if model.sending == "go" {
                        ProgressView().tint(Theme.Surface.background)
                    } else {
                        Text(Legion.goTitle).font(.body.weight(.semibold))
                    }
                }
                .foregroundStyle(Theme.Surface.background)
                .frame(maxWidth: .infinity)
                .frame(height: 44)
                .background(Capsule().fill(Theme.Text.primary))
                .contentShape(Capsule())
            }
            .buttonStyle(.pressable)
            .disabled(v.rounds.isEmpty || model.sending != nil)
            .opacity(v.rounds.isEmpty ? 0.4 : 1)
            .accessibilityIdentifier("legionGo")
        }
        .padding(.horizontal, 20)
        .padding(.vertical, 14)
    }
}

// MARK: - Member

/// A member: its callsign and role, agent·model and cost, its state, a
/// thin line of its cells taken, and its open question.
struct LegionMemberRow: View {
    let member: LegionMember
    let progress: Double
    let ask: LegionAsk?
    let model: LegionModel
    let open: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Button {
                Haptics.selection()
                open()
            } label: {
                header
            }
            .buttonStyle(.pressableRow)
            .disabled(member.ref == nil)
            progressLine
                .padding(.leading, 24)
            if let ask {
                LegionAskBlock(ask: ask, model: model, openConversation: member.ref == nil ? nil : open)
                    .padding(.leading, 24)
                    .padding(.top, 2)
                    .transition(.opacity)
            }
        }
        .padding(.horizontal, 20)
        .padding(.vertical, 12)
        .opacity(member.state == "withdrawn" ? 0.45 : 1)
        .accessibilityIdentifier("legionMember-\(member.callsign)")
    }

    private var header: some View {
        HStack(alignment: .firstTextBaseline, spacing: 10) {
            LeadAgentMark(agent: member.agent, size: 14)
                .alignmentGuide(.firstTextBaseline) { $0[VerticalAlignment.center] + 4 }
            VStack(alignment: .leading, spacing: 3) {
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    Text(Legion.callsign(member.callsign))
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(Theme.Text.primary)
                    Text(Legion.role(member.role))
                        .font(.caption)
                        .foregroundStyle(Theme.Text.secondary)
                    Spacer(minLength: 0)
                    Text(Legion.state(member.state))
                        .font(.caption.weight(member.needsYou ? .semibold : .regular))
                        .foregroundStyle(member.needsYou ? Theme.accent : Theme.Text.secondary)
                }
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    Text(Legion.agent(member))
                        .font(.caption)
                        .foregroundStyle(Theme.Text.secondary)
                        .lineLimit(1)
                    Spacer(minLength: 0)
                    Text(Legion.money(member.cost))
                        .font(.caption.monospacedDigit())
                        .foregroundStyle(Theme.Text.secondary)
                }
            }
        }
        .lineLimit(1)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
    }

    private var progressLine: some View {
        GeometryReader { g in
            ZStack(alignment: .leading) {
                Capsule().fill(Theme.Surface.separator)
                Capsule().fill(Theme.Text.primary.opacity(member.state == "done" ? 0.45 : 0.8))
                    .frame(width: g.size.width * progress)
            }
        }
        .frame(height: 2)
        .animation(Lead.enter, value: progress)
        .accessibilityHidden(true)
    }
}

/// An open question: its words, and its answers as buttons, or the
/// member's conversation when it has none to pick.
struct LegionAskBlock: View {
    let ask: LegionAsk
    let model: LegionModel
    /// Opens the asker's conversation; nil: there is none to open.
    let openConversation: (() -> Void)?

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(ask.text.isEmpty ? Lead.stateLabel(.needsYou) : ask.text)
                .font(.footnote)
                .foregroundStyle(Theme.Text.primary)
                .fixedSize(horizontal: false, vertical: true)
            if ask.options.isEmpty {
                if let openConversation {
                    pill(Legion.openConversation, symbol: "arrow.up.right", action: openConversation)
                }
            } else {
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: 8) { options }
                    VStack(alignment: .leading, spacing: 8) { options }
                }
                .disabled(model.sending != nil)
                .opacity(model.sending == ask.id ? 0.5 : 1)
            }
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(Theme.Surface.separator, lineWidth: 0.5))
        .accessibilityIdentifier("legionAsk-\(ask.id)")
    }

    @ViewBuilder private var options: some View {
        ForEach(ask.options, id: \.self) { o in
            pill(Legion.option(o), symbol: nil) {
                Haptics.selection()
                Task { await model.answer(ask, o) }
            }
        }
    }

    private func pill(_ title: String, symbol: String?, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: 4) {
                Text(title).lineLimit(2)
                if let symbol { Image(systemName: symbol).imageScale(.small) }
            }
            .font(.footnote.weight(.medium))
            .foregroundStyle(Theme.Text.primary)
            .padding(.horizontal, 12)
            .frame(minHeight: 30)
            .background(Capsule().strokeBorder(Theme.Surface.separator, lineWidth: 1))
            .contentShape(Capsule())
        }
        .buttonStyle(.pressable)
    }
}

// MARK: - Hosting

/// A tapped legion question: the conversation that shows this operation
/// next opens its battle sheet. Old requests lapse.
struct LegionRequest: Equatable, Sendable {
    let op: String
    let at: Date

    var isFresh: Bool { Date().timeIntervalSince(at) < 60 }
}

extension View {
    /// A chat's legion operation: fetched while it is on screen (and on
    /// every `legion_changed`), and the battle sheet the bar opens
    /// (`sheetShown`). The bar itself sits with the composer.
    func legion(_ model: LegionModel, context: LegionContext?, sheetShown: Binding<Bool>) -> some View {
        modifier(LegionHost(model: model, context: context, sheetShown: sheetShown))
    }
}

private struct LegionHost: ViewModifier {
    @AppEnvironment private var app
    let model: LegionModel
    let context: LegionContext?
    @Binding var sheetShown: Bool
    @State private var picked: LegionMember?
    @State private var openError: String?

    func body(content: Content) -> some View {
        content
            .task(id: taskKey) {
                guard let context else { return }
                await model.run(context) { [app] scope in app.backend(on: scope) }
            }
            .onChange(of: app.legionTick) { _, _ in model.refresh() }
            .onChange(of: model.view?.id) { _, _ in takeRequest() }
            .onChange(of: app.requestedLegion) { _, _ in
                model.refresh()
                takeRequest()
            }
            .sheet(isPresented: $sheetShown, onDismiss: {
                guard let m = picked else { return }
                picked = nil
                go(m)
            }) {
                LegionSheet(model: model) { m in
                    picked = m
                    sheetShown = false
                }
                .presentationDetents([.medium, .large])
                .presentationDragIndicator(.visible)
                .swarmFormSizing()
            }
            .alert(String(localized: "lead.cantOpen", defaultValue: "Couldn't open it"),
                   isPresented: Binding(get: { openError != nil }, set: { if !$0 { openError = nil } })) {
                Button(String(localized: "OK"), role: .cancel) { openError = nil }
            } message: {
                Text(openError ?? "")
            }
            #if DEBUG
            .onChange(of: model.shows) { _, shows in
                if shows, DevLegionFixture.autoOpen { sheetShown = true }
            }
            #endif
    }

    private var taskKey: String {
        "\(app.connectionGeneration)|\(context?.targets.map { "\($0.scope ?? "")>\($0.ref)" }.joined(separator: ",") ?? "")"
    }

    /// The battle sheet for a tapped question, once this chat's operation is it.
    private func takeRequest() {
        guard let want = app.requestedLegion else { return }
        guard want.isFresh else { app.requestedLegion = nil; return }
        guard let id = model.view?.id, id == want.op else { return }
        app.requestedLegion = nil
        sheetShown = true
    }

    private func go(_ m: LegionMember) {
        guard let ref = m.ref, let open = Legion.open(ref: ref) else { return }
        if let reason = Lead.open(open, context: model.scope, app: app) { openError = reason }
    }
}

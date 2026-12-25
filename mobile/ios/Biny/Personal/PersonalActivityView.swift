// The top of Routines: what runs in the background for you right now.
// Requests waiting for your OK first, then today's spend against the
// budget with the way into the rules, then the latest background runs
// (routines, work dispatched from the chat, routed messages).

import SwiftUI

@MainActor @Observable
final class PersonalActivityModel {
    var overview: PersonalOverview?
    var runs: [BackgroundRun] = []
    var approvals: [PersonalApproval] = []
    /// False when the Mac's Biny has no personal agent.
    var available = false
    /// The Mac answered 404: its Biny predates the personal agent, so the
    /// section says to update it instead of silently showing nothing.
    var needsMacUpdate = false
    var deciding: String?

    func load(_ api: BinyAPI?) async {
        guard let api else { return }
        do {
            guard let o = try await api.personalOverview() else {
                available = false
                needsMacUpdate = true
                return
            }
            needsMacUpdate = false
            overview = o
            let a = try await api.personalActivity(limit: 20)
            runs = a.runs
            approvals = a.approvals
            available = true
        } catch {
            // Keep what is shown; a pull to refresh tries again.
        }
    }

    func decide(_ a: PersonalApproval, approve: Bool, api: BinyAPI?) async {
        guard let api else { return }
        deciding = a.id
        defer { deciding = nil }
        do {
            try await api.decidePersonal(a.id, approve: approve)
            Haptics.notify(.success)
        } catch {
            Haptics.notify(.error)
        }
        await load(api)
    }

    func update(_ patch: JSONValue, api: BinyAPI?) async {
        guard let api else { return }
        if let o = try? await api.updatePersonalRules(patch) { overview = o } else { Haptics.notify(.error) }
    }
}

struct PersonalActivitySection: View {
    @AppEnvironment private var app
    let model: PersonalActivityModel
    @State private var showRules = false

    var body: some View {
        if model.available, let o = model.overview {
            VStack(alignment: .leading, spacing: 8) {
                ForEach(model.approvals) { a in approvalCard(a) }
                summary(o)
                if !model.runs.isEmpty { runsCard }
            }
            .sheet(isPresented: $showRules) {
                PersonalRulesView(model: model)
                    .presentationDetents([.large])
                    .presentationBackground(Theme.Personal.page)
            }
            #if DEBUG
            .task { if ProcessInfo.processInfo.environment["BINY_DEV_SCREEN"] == "rules" { showRules = true } }
            #endif
        } else if model.needsMacUpdate {
            updateMacCard
        }
    }

    private var updateMacCard: some View {
        HStack(alignment: .top, spacing: 12) {
            PersonalTile(symbol: "arrow.down.circle.fill", tint: Theme.Personal.teal)
            VStack(alignment: .leading, spacing: 3) {
                Text("Update Biny on your Mac")
                    .font(.system(size: 16, weight: .semibold))
                    .foregroundStyle(Theme.Personal.ink)
                Text("Background runs, requests waiting for your OK and their rules show here with Biny v0.4.408 or later on your Mac.")
                    .font(.system(size: 13))
                    .foregroundStyle(Theme.Personal.muted)
                    .fixedSize(horizontal: false, vertical: true)
            }
            Spacer(minLength: 0)
        }
        .padding(.leading, 12)
        .padding(.trailing, 14)
        .padding(.vertical, 14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .personalGlass(RoundedRectangle(cornerRadius: 22, style: .continuous))
    }

    private func approvalCard(_ a: PersonalApproval) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 10) {
                PersonalTile(symbol: "hand.raised.fill", tint: Theme.Personal.amber)
                VStack(alignment: .leading, spacing: 2) {
                    Text("Waiting for your OK").font(.system(size: 13, weight: .medium)).foregroundStyle(Theme.Personal.muted)
                    Text(PersonalRules.label(a.category)).font(.system(size: 16, weight: .semibold)).foregroundStyle(Theme.Personal.ink)
                }
                Spacer(minLength: 0)
            }
            Text(a.action)
                .font(.system(size: 14, design: .monospaced))
                .foregroundStyle(Theme.Personal.ink)
                .lineLimit(4)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, 12)
                .padding(.vertical, 10)
                .background(Theme.Personal.well, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
            HStack(spacing: 8) {
                Button { Task { await model.decide(a, approve: true, api: app.api) } } label: {
                    Text("Approve")
                        .font(.system(size: 16, weight: .semibold))
                        .foregroundStyle(Theme.Personal.onPrimary)
                        .frame(maxWidth: .infinity).frame(height: 44)
                        .background(Theme.Personal.primary, in: Capsule())
                }
                .buttonStyle(.pressable)
                Button { Task { await model.decide(a, approve: false, api: app.api) } } label: {
                    Text("Decline")
                        .font(.system(size: 16, weight: .semibold))
                        .foregroundStyle(Theme.Personal.ink)
                        .frame(maxWidth: .infinity).frame(height: 44)
                        .personalChip(Capsule())
                }
                .buttonStyle(.pressable)
            }
            .disabled(model.deciding == a.id || !app.status.isOnline)
        }
        .padding(14)
        .personalGlass(RoundedRectangle(cornerRadius: 24, style: .continuous))
    }

    private func summary(_ o: PersonalOverview) -> some View {
        Button {
            Haptics.selection()
            showRules = true
        } label: {
            HStack(spacing: 12) {
                PersonalTile(symbol: o.overBudget ? "pause.fill" : "gauge.with.dots.needle.33percent", tint: o.overBudget ? Theme.Personal.coral : Theme.Personal.teal)
                VStack(alignment: .leading, spacing: 3) {
                    Text(spendLine(o))
                        .font(.system(size: 16, weight: .semibold).monospacedDigit())
                        .foregroundStyle(Theme.Personal.ink)
                        .lineLimit(1)
                    Text(o.overBudget ? String(localized: "Background runs are paused until tomorrow.") : statusLine(o))
                        .font(.system(size: 13))
                        .foregroundStyle(Theme.Personal.muted)
                        .lineLimit(1)
                }
                Spacer(minLength: 0)
                Text("Rules")
                    .font(.system(size: 14, weight: .semibold))
                    .foregroundStyle(Theme.Personal.ink)
                    .padding(.horizontal, 12)
                    .frame(height: 32)
                    .personalChip(Capsule())
            }
            .padding(.leading, 12)
            .padding(.trailing, 14)
            .frame(minHeight: 76)
            .personalGlass(RoundedRectangle(cornerRadius: 22, style: .continuous))
            .contentShape(RoundedRectangle(cornerRadius: 22, style: .continuous))
        }
        .buttonStyle(.pressable)
    }

    private func spendLine(_ o: PersonalOverview) -> String {
        if let b = o.budgetUsd {
            return String(localized: "Today \(PersonalMoney.format(o.spentUsd)) of \(PersonalMoney.format(b))")
        }
        return String(localized: "Today \(PersonalMoney.format(o.spentUsd))")
    }

    private func statusLine(_ o: PersonalOverview) -> String {
        o.running == 0 ? String(localized: "Nothing running in the background") : String(localized: "\(o.running) running in the background")
    }

    private var runsCard: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Background runs").font(.system(size: 13, weight: .medium)).foregroundStyle(Theme.Personal.muted)
            VStack(spacing: 0) {
                let shown = Array(model.runs.prefix(6))
                ForEach(Array(shown.enumerated()), id: \.element.id) { i, run in
                    Button {
                        guard let id = run.threadId else { return }
                        Haptics.selection()
                        app.requestedThreadId = id
                    } label: {
                        VStack(alignment: .leading, spacing: 3) {
                            HStack(alignment: .firstTextBaseline, spacing: 8) {
                                Text(run.title)
                                    .font(.system(size: 15, weight: .medium))
                                    .foregroundStyle(Theme.Personal.ink)
                                    .lineLimit(1)
                                Spacer(minLength: 0)
                                Text(run.statusLabel)
                                    .font(.system(size: 13))
                                    .foregroundStyle(run.status == .failed ? Theme.Text.destructive : run.status == .waiting ? Theme.Personal.amber : Theme.Personal.muted)
                            }
                            Text(detail(run))
                                .font(.system(size: 13))
                                .foregroundStyle(Theme.Personal.muted)
                                .lineLimit(2)
                                .frame(maxWidth: .infinity, alignment: .leading)
                        }
                        .padding(.vertical, 9)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.pressableRow)
                    .disabled(run.threadId == nil)
                    .overlay(alignment: .bottom) {
                        if i < shown.count - 1 { Rectangle().fill(Theme.Personal.hairline).frame(height: 0.5) }
                    }
                }
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 2)
            .background(Theme.Personal.well, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        }
        .padding(14)
        .personalGlass(RoundedRectangle(cornerRadius: 24, style: .continuous))
    }

    private func detail(_ run: BackgroundRun) -> String {
        var bits = [run.kindLabel]
        if let d = run.startedAt { bits.append(d.formatted(.relative(presentation: .named, unitsStyle: .abbreviated))) }
        if run.costUsd > 0 { bits.append(PersonalMoney.format(run.costUsd)) }
        let head = bits.joined(separator: " · ")
        if let text = run.error ?? run.summary, !text.isEmpty { return head + " — " + text }
        return head
    }
}

/// What background runs may do, the daily budget, reporting and routing.
/// The same settings as the Mac's Settings → Personal agent.
struct PersonalRulesView: View {
    @AppEnvironment private var app
    @Environment(\.dismiss) private var dismiss
    let model: PersonalActivityModel
    @State private var budget = ""
    @FocusState private var budgetFocused: Bool

    var body: some View {
        let rules = model.overview?.rules ?? PersonalRules(nil)
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                VStack(alignment: .leading, spacing: 4) {
                    Text("Rules").font(.system(size: 22, weight: .semibold)).foregroundStyle(Theme.Personal.ink)
                    Text("What routines, dispatched work and routed messages may do in the background. “Ask first” holds the step and asks you here and in the chat.")
                        .font(.system(size: 14))
                        .foregroundStyle(Theme.Personal.muted)
                }
                .padding(.top, 22)

                card {
                    ForEach(Array(PersonalRules.categories.enumerated()), id: \.element) { i, c in
                        HStack(spacing: 12) {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(PersonalRules.label(c)).font(.system(size: 15, weight: .medium)).foregroundStyle(Theme.Personal.ink)
                                Text(PersonalRules.hint(c)).font(.system(size: 13)).foregroundStyle(Theme.Personal.muted)
                            }
                            Spacer(minLength: 0)
                            Picker(PersonalRules.label(c), selection: Binding(
                                get: { rules.permissions[c] ?? .allow },
                                set: { mode in
                                    Haptics.selection()
                                    Task { await model.update(["permissions": .object([c: .string(mode.rawValue)])], api: app.api) }
                                }
                            )) {
                                Text("Allow").tag(PersonalRules.Mode.allow)
                                Text("Ask first").tag(PersonalRules.Mode.ask)
                                Text("Never").tag(PersonalRules.Mode.never)
                            }
                            .labelsHidden()
                            .tint(Theme.Personal.ink)
                        }
                        .padding(.vertical, 8)
                        .overlay(alignment: .bottom) {
                            if i < PersonalRules.categories.count - 1 { Rectangle().fill(Theme.Personal.hairline).frame(height: 0.5) }
                        }
                    }
                }

                card {
                    HStack(spacing: 12) {
                        VStack(alignment: .leading, spacing: 2) {
                            Text("Daily budget").font(.system(size: 15, weight: .medium)).foregroundStyle(Theme.Personal.ink)
                            Text("Model costs of background runs. Empty for no limit.").font(.system(size: 13)).foregroundStyle(Theme.Personal.muted)
                        }
                        Spacer(minLength: 0)
                        HStack(spacing: 2) {
                            Text("$").foregroundStyle(Theme.Personal.muted)
                            TextField("No limit", text: $budget)
                                .keyboardType(.decimalPad)
                                .multilineTextAlignment(.trailing)
                                .focused($budgetFocused)
                                .frame(width: 72)
                                .onSubmit(commitBudget)
                        }
                        .font(.system(size: 16).monospacedDigit())
                        .padding(.horizontal, 10)
                        .frame(height: 36)
                        .background(Theme.Personal.well, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                    }
                    .padding(.vertical, 8)
                }

                card {
                    toggle("Text you first", "A few times a day Biny looks around and texts you when something is worth saying.", isOn: rules.proactive) {
                        ["proactive": .bool($0)]
                    }
                    divider
                    toggle("Report results to the chat", "What came of work Biny did on the side, as a message from her.", isOn: rules.reportResults) {
                        ["reportResults": .bool($0)]
                    }
                    divider
                    toggle("Route new email through the chat", "Biny decides whether to tell you, and hands real work to a thread.", isOn: rules.routeEmail) {
                        ["routing": .object(["email": .bool($0)])]
                    }
                    divider
                    toggle("Route Telegram messages through the chat", "Messages the Biny bot won’t answer itself: DMs from others, and group replies or @-mentions for you.", isOn: rules.routeTelegram) {
                        ["routing": .object(["telegram": .bool($0)])]
                    }
                    divider
                    let isLinux = model.overview?.notificationPlatform == "linux"
                    toggle(
                        isLinux ? "Route system notifications through the chat" : "Route Mac notifications through the chat",
                        isLinux ? "Other apps’ notifications on your computer, batched per app. Most are only noted." : "Other apps’ notifications on your Mac, batched per app. Most are only noted.",
                        isOn: rules.routeNotifications
                    ) {
                        ["routing": .object(["notifications": .bool($0)])]
                    }
                    if rules.routeNotifications, let status = model.overview?.notificationStatus,
                       status == "needs_access" || status == "dbus_unavailable" || status == "error" {
                        Text(notificationNotice(status: status, isLinux: isLinux))
                            .font(.system(size: 13))
                            .foregroundStyle(Theme.Status.waiting)
                            .padding(.bottom, 10)
                    }
                    divider
                    toggle("Let routed messages start work", "When off, messages are only noted.", isOn: rules.autoHandle) {
                        ["routing": .object(["autoHandle": .bool($0)])]
                    }
                }
            }
            .padding(.horizontal, Theme.Spacing.gutter)
            .padding(.bottom, 24)
        }
        .scrollDismissesKeyboard(.interactively)
        .onAppear { budget = model.overview?.rules.dailyBudgetUsd.map { Self.trim($0) } ?? "" }
        .onChange(of: budgetFocused) { _, focused in if !focused { commitBudget() } }
        .toolbar {
            ToolbarItemGroup(placement: .keyboard) {
                Spacer()
                Button("Done") { budgetFocused = false }
            }
        }
    }

    private static func trim(_ v: Double) -> String {
        v == v.rounded() ? String(Int(v)) : String(format: "%.2f", v)
    }

    private func notificationNotice(status: String, isLinux: Bool) -> LocalizedStringKey {
        switch status {
        case "needs_access":
            return "Biny on your Mac needs Full Disk Access to read notifications. Turn it on in System Settings → Privacy & Security → Full Disk Access."
        case "dbus_unavailable":
            return "Biny couldn’t connect to the desktop D-Bus session bus on your computer."
        default:
            return isLinux
                ? "Biny on your computer couldn’t read notifications. It will keep trying."
                : "Biny on your Mac couldn’t read notifications. It will keep trying."
        }
    }

    private func commitBudget() {
        let raw = budget.trimmingCharacters(in: .whitespaces).replacingOccurrences(of: ",", with: ".")
        let current = model.overview?.rules.dailyBudgetUsd
        if raw.isEmpty {
            if current != nil { Task { await model.update(["dailyBudgetUsd": .null], api: app.api) } }
            return
        }
        guard let v = Double(raw), v >= 0 else {
            budget = current.map { Self.trim($0) } ?? ""
            return
        }
        if v != current { Task { await model.update(["dailyBudgetUsd": .number(v)], api: app.api) } }
    }

    private var divider: some View { Rectangle().fill(Theme.Personal.hairline).frame(height: 0.5) }

    private func card<C: View>(@ViewBuilder _ content: () -> C) -> some View {
        VStack(alignment: .leading, spacing: 0) { content() }
            .padding(.horizontal, 14)
            .padding(.vertical, 6)
            .personalGlass(RoundedRectangle(cornerRadius: 22, style: .continuous))
    }

    private func toggle(_ title: LocalizedStringKey, _ hint: LocalizedStringKey, isOn: Bool, patch: @escaping (Bool) -> JSONValue) -> some View {
        Toggle(isOn: Binding(get: { isOn }, set: { v in
            Haptics.selection()
            Task { await model.update(patch(v), api: app.api) }
        })) {
            VStack(alignment: .leading, spacing: 2) {
                Text(title).font(.system(size: 15, weight: .medium)).foregroundStyle(Theme.Personal.ink)
                Text(hint).font(.system(size: 13)).foregroundStyle(Theme.Personal.muted)
            }
        }
        .toggleStyle(.binySwitch)
        .padding(.vertical, 10)
    }
}

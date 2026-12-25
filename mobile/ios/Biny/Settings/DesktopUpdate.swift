// The computer's own Biny update, seen and finished from the phone: a row in
// Settings, a dot on the Settings button, and a short note once per version
// when it is ready. Restarting from here skips the computer's own question
// (nobody may be at it); the phone asks instead.

import SwiftUI

struct DesktopUpdate: Sendable, Equatable {
    /// The version the computer runs.
    var current: String?
    /// The updater's state: idle, checking, update-available, downloading,
    /// update-downloaded, unsupported, error.
    var status: String
    /// The version found or downloaded.
    var version: String?
    var percent: Double?
    /// The computer's updater can look for and fetch updates (the desktop
    /// app's, a standalone biny-server's). A server without one (an older
    /// one, or one not started by its package's launcher) leaves it out.
    var supported: Bool

    init(_ json: JSONValue?) {
        current = json?["version"]?.string
        let s = json?["autoUpdateStatus"]
        status = s?["status"]?.string ?? "idle"
        version = s?["version"]?.string
        percent = s?["percent"]?.double
        supported = json?["autoUpdateSupported"]?.bool == true
    }

    var ready: Bool { status == "update-downloaded" }
    var available: Bool { status == "update-available" }
    var downloading: Bool { status == "downloading" }
    var checking: Bool { status == "checking" }
    var upToDate: Bool { status == "update-not-available" }
    /// Check for Updates goes in the row: nothing found or under way yet.
    var canCheck: Bool { supported && !ready && !available && !downloading }
    /// Worth a dot on the Settings button.
    var needsAttention: Bool { ready || available }
}

/// A restart the phone asked for, from `from`.
struct DesktopRestart: Equatable {
    var from: String?
    var at: Date

    /// Whether the computer's answer shows the restart is over: it runs
    /// another version, or holds no downloaded update any more (a new
    /// process on the same version, where the update didn't take).
    func isOver(_ u: DesktopUpdate) -> Bool { u.current != from || !u.ready }
}

/// The Settings rows under the computer's connection.
struct DesktopUpdateRows: View {
    @AppEnvironment private var app
    @State private var confirming = false
    @State private var asking = false
    @State private var result: AppModel.DesktopInstall?
    @State private var checkError: String?

    var body: some View {
        if let u = app.desktopUpdate {
            if let current = u.current {
                LabeledContent("Biny on the Computer", value: current)
            }
            if app.desktopRestarting != nil {
                HStack(spacing: SettingsGrid.inlineGapX) {
                    ProgressView().controlSize(.small)
                    Text("Restarting to Update…").foregroundStyle(.secondary)
                }
            } else if u.ready {
                Button {
                    Haptics.selection()
                    confirming = true
                } label: {
                    HStack {
                        Text("Restart to Update")
                        Spacer()
                        if let v = u.version { Text(verbatim: v).foregroundStyle(.secondary) }
                    }
                }
                .disabled(asking)
                .desktopRestartConfirmation(isPresented: $confirming, version: u.version, asking: $asking, result: $result)
                #if DEBUG
                // The question for a simulator run: BINY_DEV_CONFIRM=restart
                // (=install: as if Restart Now was tapped).
                .task {
                    switch ProcessInfo.processInfo.environment["BINY_DEV_CONFIRM"] {
                    case "restart": confirming = true
                    case "install": _ = await app.installDesktopUpdate()
                    default: break
                    }
                }
                #endif
            } else if u.available {
                Button {
                    Haptics.selection()
                    app.downloadDesktopUpdate()
                } label: {
                    HStack {
                        Text("Download Update")
                        Spacer()
                        if let v = u.version { Text(verbatim: v).foregroundStyle(.secondary) }
                    }
                }
            } else if u.downloading {
                VStack(alignment: .leading, spacing: SettingsGrid.stackGapY) {
                    HStack {
                        Text("Downloading Update")
                        Spacer()
                        if let p = u.percent { Text(verbatim: "\(Int(p))%").foregroundStyle(.secondary).monospacedDigit() }
                    }
                    ProgressView(value: min(max((u.percent ?? 0) / 100, 0), 1))
                }
            } else if u.canCheck {
                Button {
                    Haptics.selection()
                    Task { checkError = await app.checkDesktopUpdate() }
                } label: {
                    HStack {
                        Text("Check for Updates")
                        Spacer()
                        if u.checking {
                            ProgressView().controlSize(.small)
                        } else if u.upToDate {
                            Text("Up to Date").foregroundStyle(.secondary)
                        }
                    }
                }
                .disabled(u.checking)
                .alert("Couldn't Check for Updates", isPresented: Binding(get: { checkError != nil }, set: { if !$0 { checkError = nil } })) {
                    Button("OK", role: .cancel) {}
                } message: {
                    Text(checkError ?? "")
                }
            }
        }
    }
}

/// Update All, under the list of paired computers: every one of them
/// updated at once (AppModel.updateAllDevices), then what came of it.
struct UpdateAllDevicesRow: View {
    @AppEnvironment private var app
    @State private var confirming = false
    @State private var summary: String?

    var body: some View {
        Button {
            Haptics.selection()
            confirming = true
        } label: {
            HStack {
                Label("Update All Devices", systemImage: "arrow.down.circle")
                Spacer()
                if let p = app.updatingAll {
                    ProgressView().controlSize(.small)
                    Text(verbatim: "\(p.done)/\(p.total)").foregroundStyle(.secondary).monospacedDigit()
                }
            }
        }
        .accessibilityIdentifier("settings.updateAll")
        .disabled(app.updatingAll != nil)
        .confirmationDialog("Update Biny on all your devices?", isPresented: $confirming, titleVisibility: .visible) {
            Button("Update All") {
                Task {
                    let outcomes = await app.updateAllDevices()
                    guard !outcomes.isEmpty else { return }
                    Haptics.notify(.success)
                    summary = Self.summary(outcomes)
                }
            }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("Each one downloads its update and restarts on it. A reply being written there stops.")
        }
        .alert("Update All Devices", isPresented: Binding(get: { summary != nil }, set: { if !$0 { summary = nil } })) {
            Button("OK", role: .cancel) {}
        } message: {
            Text(summary ?? "")
        }
    }

    static func summary(_ outcomes: [AppModel.DeviceUpdateOutcome]) -> String {
        func n(_ o: AppModel.DeviceUpdateOutcome) -> Int { outcomes.filter { $0 == o }.count }
        var lines: [String] = []
        if n(.restarting) > 0 { lines.append(String(localized: "\(n(.restarting)) restarting to update")) }
        if n(.upToDate) > 0 { lines.append(String(localized: "\(n(.upToDate)) already up to date")) }
        if n(.askedOnComputer) > 0 { lines.append(String(localized: "\(n(.askedOnComputer)) asking on the computer first")) }
        if n(.unsupported) > 0 { lines.append(String(localized: "\(n(.unsupported)) can't be updated from the phone")) }
        if n(.unreachable) > 0 { lines.append(String(localized: "\(n(.unreachable)) couldn't be reached")) }
        if n(.failed) > 0 { lines.append(String(localized: "\(n(.failed)) couldn't update")) }
        return lines.joined(separator: "\n")
    }
}

extension View {
    /// The phone's Restart Now / Cancel before it restarts the computer's
    /// Biny, then what came of it.
    func desktopRestartConfirmation(isPresented: Binding<Bool>, version: String?, asking: Binding<Bool>, result: Binding<AppModel.DesktopInstall?>) -> some View {
        modifier(DesktopRestartConfirmation(isPresented: isPresented, version: version, asking: asking, result: result))
    }
}

private struct DesktopRestartConfirmation: ViewModifier {
    @AppEnvironment private var app
    @Binding var isPresented: Bool
    let version: String?
    @Binding var asking: Bool
    @Binding var result: AppModel.DesktopInstall?

    private var title: String { String(localized: "Restart Biny on the computer to update?") }

    func body(content: Content) -> some View {
        content
            .confirmationDialog(title, isPresented: $isPresented, titleVisibility: .visible) {
                Button("Restart Now") {
                    asking = true
                    Task {
                        let r = await app.installDesktopUpdate()
                        asking = false
                        if r == .restarting {
                            Haptics.notify(.success)
                        } else {
                            result = r
                        }
                    }
                }
                Button("Cancel", role: .cancel) {}
            } message: {
                Text("Biny closes and reopens on the new version, which takes a few seconds. A reply being written stops.")
            }
            .alert(alertTitle, isPresented: Binding(get: { result != nil }, set: { if !$0 { result = nil } })) {
                Button("OK", role: .cancel) {}
            } message: {
                Text(alertMessage)
            }
    }

    private var alertTitle: String {
        switch result {
        case .askedOnComputer: String(localized: "Confirm on the computer")
        default: String(localized: "Couldn't restart")
        }
    }

    private var alertMessage: String {
        switch result {
        case .askedOnComputer: String(localized: "This version of Biny on the computer asks there before it restarts. Updates after this one can be finished from the phone.")
        case .failed(let m): m
        default: ""
        }
    }
}

/// A small dot on the Settings button while the computer has an update.
struct DesktopUpdateDot: ViewModifier {
    @AppEnvironment private var app

    func body(content: Content) -> some View {
        content.overlay(alignment: .topTrailing) {
            if app.desktopUpdate?.needsAttention == true, app.desktopRestarting == nil {
                Circle()
                    .fill(Theme.accent)
                    .frame(width: 7, height: 7)
                    .offset(x: 3, y: -2)
                    .transition(.opacity)
                    .accessibilityHidden(true)
            }
        }
    }
}

extension View {
    func desktopUpdateDot() -> some View { modifier(DesktopUpdateDot()) }
}

/// Drops in under the status bar once per version when an update is ready on
/// the computer, wherever the phone is (herdr included), and leaves on its
/// own. Restart from it, or later from Settings.
struct DesktopUpdateNote: View {
    @AppEnvironment private var app
    @State private var shown: String?
    @State private var confirming = false
    @State private var asking = false
    @State private var result: AppModel.DesktopInstall?

    private static let seenKey = "desktopUpdateNoteSeen"

    /// The version and computer this note would announce.
    private var announce: String? {
        guard let p = app.pairing, let u = app.desktopUpdate, u.ready, app.desktopRestarting == nil, let v = u.version else { return nil }
        return "\(p.id)|\(v)"
    }

    var body: some View {
        ZStack {
            if shown != nil, let v = app.desktopUpdate?.version {
                HStack(spacing: 12) {
                    Image(systemName: "arrow.down.circle")
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(Theme.accent)
                    VStack(alignment: .leading, spacing: 1) {
                        Text("Biny \(v) is ready")
                            .font(.subheadline.weight(.semibold))
                        Group {
                            // Which computer, when the phone knows its name
                            // (several can be paired; a relay pairing's
                            // host is the relay's, so it never stands in).
                            if let name = app.pairing?.name, !name.isEmpty { Text("On \(name)") } else { Text("On your computer") }
                        }
                            .font(.caption)
                            .lineLimit(1)
                            .foregroundStyle(.secondary)
                    }
                    Button("Restart") {
                        Haptics.selection()
                        confirming = true
                    }
                    .font(.subheadline.weight(.semibold))
                    .buttonStyle(.borderless)
                    .disabled(asking)
                }
                .foregroundStyle(Theme.Text.primary)
                .padding(.leading, 16)
                .padding(.trailing, 18)
                .padding(.vertical, 10)
                .floatingChrome(Capsule(), interactive: true)
                .shadow(color: Theme.shade(0.14), radius: 10, y: 4)
                .padding(.top, 6)
                .gesture(DragGesture(minimumDistance: 8).onEnded { g in
                    if g.translation.height < 0 { withAnimation(Motion.snappy) { shown = nil } }
                })
                .transition(.move(edge: .top).combined(with: .opacity).combined(with: .scale(scale: 0.92, anchor: .top)))
                .accessibilityElement(children: .contain)
            }
        }
        .desktopRestartConfirmation(isPresented: $confirming, version: app.desktopUpdate?.version, asking: $asking, result: $result)
        .animation(.spring(response: 0.45, dampingFraction: 0.82), value: shown)
        .onChange(of: confirming) { _, on in
            // Answered (either way) is seen: the note's job is done.
            if !on { shown = nil }
        }
        .task(id: announce) {
            guard let key = announce else {
                shown = nil
                return
            }
            let seen = UserDefaults.standard.stringArray(forKey: Self.seenKey) ?? []
            #if DEBUG
            let again = ProcessInfo.processInfo.environment["BINY_DEV_UPDATE_NOTE"] != nil
            #else
            let again = false
            #endif
            guard again || !seen.contains(key) else { return }
            UserDefaults.standard.set(Array((seen + [key]).suffix(20)), forKey: Self.seenKey)
            try? await Task.sleep(for: .seconds(1))
            guard !Task.isCancelled else { return }
            shown = key
            Haptics.selection()
            try? await Task.sleep(for: .seconds(again ? 600 : 8))
            if shown == key, !confirming { shown = nil }
        }
    }
}

// First run: camera-first pairing gate. Scan the QR from the Mac's
// Settings → Remote Access, or paste the link. Settings presents it again
// to add another Mac.

import SwiftUI

struct PairingView: View {
    @AppEnvironment private var app
    /// Set when adding a Mac from Settings: the page gets a close button
    /// and hands back once paired.
    var onDone: (() -> Void)?
    @State private var scanning = false
    @State private var pasting = false
    @State private var pasted = ""
    @State private var error: String?

    var body: some View {
        VStack(spacing: 0) {
            Spacer()
            Image(AppIconStore.shared.current.displayAssetName)
                .resizable()
                .frame(width: 88, height: 88)
                .clipShape(RoundedRectangle(cornerRadius: 22, style: .continuous))
                .padding(.bottom, 28)
            Text(onDone == nil ? "Biny" : "Add a Device")
                .font(.system(size: 34, weight: .bold))
            Text(onDone == nil ? "Your computer's agent, in your pocket." : "Switch between your devices from the title of your chats.")
                .font(.body)
                .foregroundStyle(.secondary)
                .padding(.top, 6)
            Spacer()
            VStack(spacing: 12) {
                Button {
                    scanning = true
                } label: {
                    Label("Scan QR code", systemImage: "qrcode.viewfinder")
                        .font(.body.weight(.semibold))
                        .frame(maxWidth: .infinity)
                        .frame(height: 50)
                }
                .buttonStyle(.borderedProminent).foregroundStyle(Theme.Palette.primaryForeground)
                .buttonBorderShape(.roundedRectangle(radius: 14))
                Button("Paste a pairing link") { pasting = true }
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(.secondary)
                    .padding(.vertical, 6)
            }
            .padding(.horizontal, 24)
            Text("On your computer, open Biny → Settings → Remote Access.")
                .font(.footnote)
                .foregroundStyle(.tertiary)
                .multilineTextAlignment(.center)
                .padding(.top, 18)
                .padding(.bottom, 24)
        }
        .frame(maxWidth: .infinity)
        .overlay(alignment: .topTrailing) {
            if let onDone {
                Button(action: onDone) {
                    Image(systemName: "xmark")
                        .font(.system(size: 13, weight: .semibold))
                        .foregroundStyle(.secondary)
                        .frame(width: 30, height: 30)
                        .background(Circle().fill(Color.primary.opacity(0.07)))
                }
                .accessibilityLabel("Close")
                .padding(16)
            }
        }
        .background(Theme.Surface.background)
        .fullScreenCover(isPresented: $scanning) {
            QRScannerView(onCode: { code in scanning = false; apply(code) }, onCancel: { scanning = false })
        }
        .alert("Paste pairing link", isPresented: $pasting) {
            TextField("biny://connect?…", text: $pasted)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
            Button("Connect") { apply(pasted); pasted = "" }
            Button("Cancel", role: .cancel) { pasted = "" }
        }
        .alert("Couldn't pair", isPresented: Binding(get: { error != nil }, set: { if !$0 { error = nil } })) {
            Button("OK") { error = nil }
        } message: { Text(error ?? "") }
    }

    private func apply(_ raw: String) {
        guard let link = PairingLink.parse(raw) else {
            error = String(localized: "That isn't a Biny pairing link.")
            Haptics.notify(.error)
            return
        }
        do {
            try app.pair(with: link)
            Haptics.notify(.success)
            onDone?()
        } catch {
            self.error = error.localizedDescription
        }
    }
}

import SwiftUI
import VisionKit

/// 连接电脑的入口：扫码或粘贴配对链接，以表单方式弹出。
enum ConnectSheet: String, Identifiable {
    case scan, paste
    var id: String { rawValue }
}

extension View {
    /// 扫码与粘贴配对链接两个 Sheet；首次配对页、设置页和设备菜单共用。
    func connectSheets(_ sheet: Binding<ConnectSheet?>) -> some View {
        modifier(ConnectSheets(sheet: sheet))
    }
}

private struct ConnectSheets: ViewModifier {
    @Environment(AppModel.self) private var app
    @Binding var sheet: ConnectSheet?

    func body(content: Content) -> some View {
        content.sheet(item: $sheet) { kind in
            switch kind {
            case .scan:
                QRScannerSheet { value in
                    sheet = nil
                    Task { await app.connect(value) }
                }
            case .paste:
                PasteLinkSheet()
            }
        }
    }
}

/// 还没有配对任何电脑时的首屏：白兔头像、三步说明，主操作是扫码。
struct WelcomeView: View {
    @Environment(AppModel.self) private var app
    @State private var sheet: ConnectSheet?

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 28) {
                VStack(alignment: .leading, spacing: 12) {
                    BunnyAvatar(size: 72)
                    Text("在手机上继续电脑里的工作")
                        .font(.system(size: 28, weight: .bold))
                        .foregroundStyle(Palette.text)
                    Text("连接后可以和电脑上的 Biny 对话、看工具执行过程，并处理授权请求。电脑和手机之间全程端到端加密。")
                        .font(.system(size: 16))
                        .foregroundStyle(Palette.secondary)
                }
                VStack(alignment: .leading, spacing: 14) {
                    StepRow(number: 1, text: "在电脑上打开 Biny「设置 → 远程访问」，开启「允许手机连接」。")
                    StepRow(number: 2, text: "点下方「扫码连接电脑」，对准设置页里的二维码。")
                    StepRow(number: 3, text: "连接后在主页说话或打字，就会发给电脑上的 Biny。")
                }
                VStack(spacing: 12) {
                    Button { sheet = QRScannerView.isAvailable ? .scan : .paste } label: {
                        Label("扫码连接电脑", systemImage: "qrcode.viewfinder")
                            .font(.system(size: 17, weight: .semibold))
                            .foregroundStyle(Palette.background)
                            .frame(maxWidth: .infinity, minHeight: 52)
                            .background(Capsule().fill(Palette.text))
                    }
                    .buttonStyle(.plain)
                    .disabled(app.phase == .connecting)
                    Button("没有二维码？粘贴配对链接") { sheet = .paste }
                        .font(.subheadline)
                        .foregroundStyle(Palette.blue)
                        .disabled(app.phase == .connecting)
                }
                if app.phase == .connecting {
                    HStack(spacing: 8) { ProgressView(); Text("正在连接电脑…").foregroundStyle(Palette.secondary) }
                }
                if let error = app.pairError {
                    Label(error, systemImage: "exclamationmark.triangle")
                        .foregroundStyle(Palette.red)
                        .font(.callout)
                }
            }
            .padding(24)
        }
        .background(Palette.background.ignoresSafeArea())
        .connectSheets($sheet)
    }
}

private struct StepRow: View {
    let number: Int
    let text: String

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 12) {
            Text("\(number)")
                .font(.footnote.weight(.bold))
                .foregroundStyle(Palette.background)
                .frame(width: 22, height: 22)
                .background(Circle().fill(Palette.text))
            Text(text).font(.system(size: 15)).foregroundStyle(Palette.text)
        }
    }
}

struct PasteLinkSheet: View {
    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var dismiss
    @State private var link = ""

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("biny://connect?…", text: $link, axis: .vertical)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .font(.callout.monospaced())
                } footer: {
                    Text("在电脑 Biny「设置 → 远程访问」点「复制」。链接相当于这台电脑的访问钥匙，只保存在这台手机的钥匙串中。")
                }
                // 系统粘贴按钮由用户点击授权，不会在打开页面时触发剪贴板访问提示。
                PasteButton(payloadType: String.self) { strings in
                    guard let value = strings.first else { return }
                    Task { @MainActor in link = value.trimmingCharacters(in: .whitespacesAndNewlines) }
                }
            }
            .navigationTitle("粘贴配对链接")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("取消") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("连接") {
                        let value = link.trimmingCharacters(in: .whitespacesAndNewlines)
                        dismiss()
                        Task { await app.connect(value) }
                    }
                    .disabled(link.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                }
            }
        }
    }
}

/// 系统 VisionKit 扫码：只接受 biny://connect 开头的二维码，识别到第一条即返回。
struct QRScannerView: UIViewControllerRepresentable {
    let onFound: (String) -> Void

    @MainActor static var isAvailable: Bool { DataScannerViewController.isSupported && DataScannerViewController.isAvailable }

    func makeUIViewController(context: Context) -> DataScannerViewController {
        let controller = DataScannerViewController(recognizedDataTypes: [.barcode(symbologies: [.qr])], qualityLevel: .balanced, isHighlightingEnabled: true)
        controller.delegate = context.coordinator
        try? controller.startScanning()
        return controller
    }

    func updateUIViewController(_ controller: DataScannerViewController, context: Context) {}

    static func dismantleUIViewController(_ controller: DataScannerViewController, coordinator: Coordinator) {
        controller.stopScanning()
    }

    func makeCoordinator() -> Coordinator { Coordinator(onFound: onFound) }

    final class Coordinator: NSObject, DataScannerViewControllerDelegate {
        let onFound: (String) -> Void
        private var delivered = false
        init(onFound: @escaping (String) -> Void) { self.onFound = onFound }

        func dataScanner(_ dataScanner: DataScannerViewController, didAdd addedItems: [RecognizedItem], allItems: [RecognizedItem]) {
            guard !delivered else { return }
            for item in addedItems {
                if case .barcode(let barcode) = item, let value = barcode.payloadStringValue, value.hasPrefix("biny://connect") {
                    delivered = true
                    dataScanner.stopScanning()
                    onFound(value)
                    return
                }
            }
        }
    }
}

struct QRScannerSheet: View {
    @Environment(\.dismiss) private var dismiss
    let onFound: (String) -> Void

    var body: some View {
        NavigationStack {
            QRScannerView(onFound: onFound)
                .ignoresSafeArea()
                .navigationTitle("扫描电脑上的二维码")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar { ToolbarItem(placement: .cancellationAction) { Button("取消") { dismiss() } } }
        }
    }
}

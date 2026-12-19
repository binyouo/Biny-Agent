import SwiftUI

extension SessionModel {
    func workspaceRequest(_ method: String, _ command: [String: Any]) -> [String: Any] {
        ["method": method, "sessionId": sessionId, "projectId": projectId, "command": command]
    }
}

private struct BrowserTab: Decodable, Identifiable {
    let id, title, url: String
    let loading, canGoBack, canGoForward: Bool
    let error: String?
}

private struct BrowserFrame: Decodable {
    let tabs: [BrowserTab]
    let current, hash, image: String?
    let controlling: Bool
    var selected: BrowserTab? { tabs.first { $0.id == current } }
}

struct WorkspaceBrowser: View {
    @Environment(AppModel.self) private var app
    @Environment(\.scenePhase) private var phase
    let session: SessionModel
    @Binding var full: Bool
    @State private var frame: BrowserFrame?
    @State private var image: UIImage?
    @State private var tab: String?
    @State private var failure: String?
    @State private var editing = false
    @State private var address = ""
    @State private var text = ""
    @State private var typing = false
    @State private var tabs = false
    @State private var taking = false
    @State private var creating = false
    @State private var revision = 0
    @State private var cursor = CGPoint(x: 0.5, y: 0.5)
    @State private var sending: Task<Void, Never>?
    @State private var inputEpoch = 0
    @State private var scroll = CGPoint.zero
    @State private var scrollTask: Task<Void, Never>?
    @State private var addressError = false
    @FocusState private var focus: Bool

    private var control: Bool { frame?.controlling == true && failure == nil }
    private var current: BrowserTab? { frame?.selected }

    var body: some View {
        VStack(spacing: 8) {
            HStack(spacing: 12) {
                Button("后退", systemImage: "chevron.left") { send("back") }.disabled(!control || current?.canGoBack != true)
                Button("前进", systemImage: "chevron.right") { send("forward") }.disabled(!control || current?.canGoForward != true)
                HStack {
                    if editing {
                        TextField("输入网址", text: $address)
                            .keyboardType(.URL).textInputAutocapitalization(.never).autocorrectionDisabled()
                            .focused($focus).submitLabel(.go).onSubmit(navigate)
                        Button("前往", systemImage: "arrow.right") { navigate() }
                        Button("取消", systemImage: "xmark") { editing = false }
                    } else {
                        Button { beginAddress(false) } label: {
                            Text(current?.url.isEmpty == false ? current!.url : "输入网址")
                                .lineLimit(1).truncationMode(.middle).frame(maxWidth: .infinity)
                        }
                        if current?.loading == true { ProgressView() }
                        else { Button("刷新", systemImage: "arrow.clockwise") { send("reload") }.disabled(!control || current == nil) }
                    }
                }
                .font(.subheadline).padding(.horizontal, 12).frame(height: 42).background(Palette.control, in: Capsule())
                Button("标签页", systemImage: "square.on.square") { tabs = true }
            }
            .labelStyle(.iconOnly).padding(.horizontal, 16)
            Group {
                if let failure {
                    ContentUnavailableView { Label("无法查看网页", systemImage: "globe") } description: { Text(failure) }
                    actions: { Button("重试") { self.failure = nil; revision += 1 } }
                } else if frame == nil {
                    ProgressView("连接电脑浏览器，请在电脑上允许访问")
                } else if let problem = current?.error {
                    ContentUnavailableView("载入失败", systemImage: "globe", description: Text(problem))
                } else if current?.url.isEmpty != false {
                    ContentUnavailableView { Label("还没有打开网页", systemImage: "globe") }
                    description: { Text("网页会在电脑上的项目浏览器里打开。") }
                    actions: { Button("打开网页") { beginAddress(current == nil) } }
                } else if let image {
                    ScreenSurface(track: nil, image: image, mode: .touch, controlling: control, cursor: $cursor, onInput: input, onViewPixels: { _ in })
                        .id(current?.id)
                } else { ProgressView("等待网页画面") }
            }.frame(maxWidth: .infinity, maxHeight: .infinity)
            if control && typing {
                HStack {
                    TextField("发送到网页", text: $text).textFieldStyle(.roundedBorder).onSubmit(insert)
                    Button("输入", action: insert)
                    Button("退格", systemImage: "delete.left") { send("key", ["key": "Backspace"]) }.labelStyle(.iconOnly)
                    Button("回车", systemImage: "return") { send("key", ["key": "Enter"]) }.labelStyle(.iconOnly)
                }.padding(.horizontal)
            }
            HStack(spacing: 14) {
                Circle().fill(control ? Palette.amber : Palette.green).frame(width: 7, height: 7)
                Text(control ? "你正在控制" : "电脑浏览器 · 只看").font(.subheadline)
                Spacer()
                if control {
                    Button("键盘", systemImage: "keyboard") { typing.toggle() }.labelStyle(.iconOnly)
                    Button("交还") { release() }
                } else {
                    Button("接管") { taking = true }.disabled(frame == nil || failure != nil)
                }
                Button(full ? "退出全屏" : "全屏", systemImage: full ? "arrow.down.right.and.arrow.up.left" : "arrow.up.left.and.arrow.down.right") { full.toggle() }.labelStyle(.iconOnly)
            }.padding().background(.bar)
        }
        .sheet(isPresented: $tabs) {
            NavigationStack {
                List {
                    ForEach(frame?.tabs ?? []) { item in
                        HStack {
                            Button {
                                tab = item.id; image = nil; frame = nil; tabs = false; revision += 1
                            } label: {
                                VStack(alignment: .leading) {
                                    Text(item.title).lineLimit(1)
                                    Text(item.url).font(.caption).foregroundStyle(.secondary).lineLimit(1)
                                }.frame(maxWidth: .infinity, alignment: .leading)
                            }
                            if item.id == current?.id { Image(systemName: "checkmark") }
                            if control { Button("关闭", systemImage: "xmark") { send("close", ["tabId": item.id]); tabs = false }.labelStyle(.iconOnly) }
                        }.buttonStyle(.borderless)
                    }
                    Button("新建标签页", systemImage: "plus") { tabs = false; beginAddress(true) }
                }.navigationTitle("电脑上的标签页").navigationBarTitleDisplayMode(.inline)
                .toolbar { SheetDoneButton() }
            }
        }
        .confirmationDialog("接管项目浏览器？", isPresented: $taking, titleVisibility: .visible) {
            Button("接管") { send("take") }
        } message: { Text("接管期间，Biny 在这个项目里的浏览器操作会被阻止。切走或退出后自动交还。") }
        .alert("请输入有效的 HTTP 或 HTTPS 网址", isPresented: $addressError) { Button("好") {} }
        .task(id: "\(session.openGeneration)-\(revision)-\(phase == .active)") { await watch() }
        .onChange(of: phase) { _, next in if next != .active { release() } }
        .onDisappear { release() }
    }

    private func beginAddress(_ new: Bool) {
        guard control else { taking = true; return }
        creating = new
        address = new ? "" : current?.url ?? ""
        editing = true
        focus = true
    }

    private func navigate() {
        var url = address.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !url.isEmpty else { return }
        if !url.contains("://") { url = (url.hasPrefix("localhost") || url.hasPrefix("127.") ? "http://" : "https://") + url }
        guard let parsed = URL(string: url), let scheme = parsed.scheme?.lowercased(), ["http", "https"].contains(scheme),
              parsed.host?.isEmpty == false, parsed.absoluteString.utf16.count <= 8192 else { addressError = true; return }
        send(creating || current == nil ? "new" : "navigate", ["url": parsed.absoluteString])
        editing = false
    }

    private func insert() {
        guard !text.isEmpty else { return }
        guard text.utf16.count <= 8192 else { failure = "输入过长，请分段发送。"; return }
        send("text", ["text": text])
        text = ""
    }

    private func input(_ event: [String: Any], _: Bool) {
        guard control, let kind = event["kind"] as? String, kind == "click" || kind == "scroll" else { return }
        guard event["button"] == nil else { return }
        if kind == "click" {
            send(kind, event.filter { ["x", "y", "clicks"].contains($0.key) })
            return
        }
        // 手势每帧都会回调。把一趟网络往返内的滚动合起来，避免手指停下后继续滚动。
        scroll.x += event["dx"] as? Double ?? 0
        scroll.y += event["dy"] as? Double ?? 0
        guard scrollTask == nil else { return }
        let epoch = inputEpoch
        let target = current?.id
        scrollTask = Task {
            defer { if epoch == inputEpoch { scrollTask = nil; scroll = .zero } }
            while scroll != .zero, control, target == current?.id, !Task.isCancelled {
                let delta = scroll
                scroll = .zero
                var fields = event.filter { ["x", "y"].contains($0.key) }
                fields["dx"] = min(5000, max(-5000, Int(delta.x)))
                fields["dy"] = min(5000, max(-5000, Int(delta.y)))
                send("scroll", fields)
                await sending?.value
            }
        }
    }

    private func release() {
        inputEpoch += 1
        scrollTask?.cancel()
        scrollTask = nil
        scroll = .zero
        sending?.cancel()
        sending = nil
        editing = false; typing = false; text = ""
        if frame != nil || tab != nil {
            Task { try? await app.perform(session.workspaceRequest("browser", ["type": "release"])) }
        }
        frame = nil; image = nil
        revision += 1
    }

    private func send(_ type: String, _ fields: [String: Any] = [:]) {
        let previous = sending
        var command = fields
        command["type"] = type
        if !["take","new"].contains(type), command["tabId"] == nil { command["tabId"] = current?.id }
        let generation = app.connectionGeneration
        let epoch = inputEpoch
        sending = Task {
            await previous?.value
            guard !Task.isCancelled, epoch == inputEpoch, generation == app.connectionGeneration, phase == .active else { return }
            do {
                struct Reply: Decodable { let current: String? }
                let result = try await app.request(session.workspaceRequest("browser", command), as: Reply.self)
                guard !Task.isCancelled else { return }
                if type == "take" { revision += 1 }
                if let next = result.current { tab = next; frame = nil; image = nil; revision += 1 }
            } catch { if !Task.isCancelled { failure = error.localizedDescription } }
        }
    }

    private func watch() async {
        guard phase == .active else { return }
        failure = nil
        do {
            while !Task.isCancelled && failure == nil {
                var command: [String: Any] = ["type": "view"]
                command["tabId"] = tab
                command["hash"] = frame?.hash
                let result = try await app.request(session.workspaceRequest("browser", command), as: BrowserFrame.self)
                try Task.checkCancellation()
                if result.hash == nil || result.current != current?.id { image = nil }
                if result.current != current?.id || !result.controlling {
                    typing = false; text = ""
                }
                if let data = result.image.flatMap({ Data(base64Encoded: $0) }) { image = UIImage(data: data) }
                frame = result
                tab = result.current
                try await Task.sleep(for: .milliseconds(control ? 130 : 400))
            }
        } catch { if !Task.isCancelled { failure = error.localizedDescription } }
    }
}

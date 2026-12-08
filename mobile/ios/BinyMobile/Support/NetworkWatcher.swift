import Foundation
import Network

/// 手机当前所在的网络。key 用接口名和网关区分不同网络；local 表示 Wi-Fi、有线或 VPN，这时才可能与电脑同网。
struct NetworkState: Equatable {
    let key: String
    let local: Bool

    var body: [String: Any] { ["key": key, "local": local] }
}

/// 监听网络变化：引擎据此决定要不要先试局域网直连，换网后重新尝试或确认直连还通。
@MainActor
final class NetworkWatcher {
    private(set) var current: NetworkState?
    var onChange: ((NetworkState) -> Void)?
    private let monitor = NWPathMonitor()

    init() {
        monitor.pathUpdateHandler = { [weak self] path in
            let state = Self.state(of: path)
            Task { @MainActor in
                guard let self, self.current != state else { return }
                self.current = state
                self.onChange?(state)
            }
        }
        monitor.start(queue: DispatchQueue(label: "biny.network"))
    }

    deinit { monitor.cancel() }

    nonisolated private static func state(of path: NWPath) -> NetworkState {
        guard path.status == .satisfied else { return NetworkState(key: "offline", local: false) }
        let used = path.availableInterfaces.filter { path.usesInterfaceType($0.type) && $0.type != .loopback }
        let names = used.map(\.name).sorted()
        let gateways = path.gateways.map { "\($0)" }.sorted()
        // VPN 通常表现为 other 类型的 utun 接口；VPN 两端可能就是电脑所在的网络。
        let local = path.usesInterfaceType(.wifi) || path.usesInterfaceType(.wiredEthernet) || path.usesInterfaceType(.other)
        return NetworkState(key: (names + ["gw"] + gateways).joined(separator: ","), local: local)
    }
}

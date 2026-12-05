import Foundation
import Network

struct NetworkState: Equatable {
    let key: String
    let local: Bool

    var body: [String: Any] { ["key": key, "local": local] }
}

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
        let local = path.usesInterfaceType(.wifi) || path.usesInterfaceType(.wiredEthernet) || path.usesInterfaceType(.other)
        return NetworkState(key: (names + ["gw"] + gateways).joined(separator: ","), local: local)
    }
}

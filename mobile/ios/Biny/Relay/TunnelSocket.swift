import Foundation

/// What a tunnel link runs on: a WebSocket (the relay, and the Mac's LAN,
/// tailnet or public address) or a WebRTC data channel (RTCDirect.swift).
/// Shaped after URLSessionWebSocketTask, which the tunnel was written on:
/// the handshake is text messages, the AEAD frames binary ones.
protocol TunnelSocket: AnyObject, Sendable {
    /// Hands `message` to the socket; messages go out in the order handed.
    func send(_ message: URLSessionWebSocketTask.Message, completionHandler: @escaping @Sendable (Error?) -> Void)
    func receive() async throws -> URLSessionWebSocketTask.Message
    /// The handler runs when the Mac's pong comes, or with an error.
    func sendPing(pongReceiveHandler: @escaping @Sendable (Error?) -> Void)
    /// The close code the Mac (or the relay) sent; nil without one.
    var peerCloseCode: Int? { get }
    var peerCloseReason: String? { get }
    /// The HTTP status of the upgrade, when there was one.
    var upgradeStatus: Int? { get }
    /// Ends the link: `normal` for a goodbye, else going away (a dial given up).
    func close(normal: Bool)
}

extension TunnelSocket {
    func send(_ message: URLSessionWebSocketTask.Message) async throws {
        try await withCheckedThrowingContinuation { (c: CheckedContinuation<Void, Error>) in
            send(message) { error in
                if let error { c.resume(throwing: error) } else { c.resume() }
            }
        }
    }
}

/// The WebSocket road.
final class WebSocketTunnel: TunnelSocket, @unchecked Sendable {
    let task: URLSessionWebSocketTask
    let session: URLSession

    init(task: URLSessionWebSocketTask, session: URLSession) {
        self.task = task
        self.session = session
    }

    func send(_ message: URLSessionWebSocketTask.Message, completionHandler: @escaping @Sendable (Error?) -> Void) {
        task.send(message, completionHandler: completionHandler)
    }

    func receive() async throws -> URLSessionWebSocketTask.Message {
        try await task.receive()
    }

    func sendPing(pongReceiveHandler: @escaping @Sendable (Error?) -> Void) {
        task.sendPing(pongReceiveHandler: pongReceiveHandler)
    }

    var peerCloseCode: Int? { task.closeCode == .invalid ? nil : task.closeCode.rawValue }
    var peerCloseReason: String? { task.closeReason.flatMap { String(data: $0, encoding: .utf8) } }
    var upgradeStatus: Int? { (task.response as? HTTPURLResponse)?.statusCode }

    func close(normal: Bool) {
        task.cancel(with: normal ? .normalClosure : .goingAway, reason: nil)
        session.invalidateAndCancel()
    }
}

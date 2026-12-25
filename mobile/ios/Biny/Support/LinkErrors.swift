import Foundation

extension Error {
    /// A task cancelled under its caller: the view went away, or the
    /// connection was rebuilt and the work starts again on the new one.
    /// Never something to show.
    var isCancellation: Bool {
        if self is CancellationError { return true }
        if let u = self as? URLError, u.code == .cancelled { return true }
        let ns = self as NSError
        return ns.domain == NSURLErrorDomain && ns.code == NSURLErrorCancelled
    }

    /// The link to the computer dropped under the request: the tunnel
    /// closed or is redialling, or the network went. The connection banner
    /// says so and the load runs again once the link is back; the screen
    /// must not turn into "couldn't load" over it (yetone, 2026-11-26: a
    /// relay drop left a chat on "无法加载对话（Swift.CancellationError 错误1）").
    var isLinkDrop: Bool {
        if isCancellation || self is DeliveryUnknown { return true }
        if let r = self as? RelayError {
            switch r {
            case .closed, .unsent, .notConnected, .timeout: return true
            default: return false
            }
        }
        if let u = self as? URLError {
            switch u.code {
            case .networkConnectionLost, .notConnectedToInternet, .timedOut, .cannotConnectToHost, .dataNotAllowed, .internationalRoamingOff:
                return true
            default:
                return false
            }
        }
        return false
    }
}

/// A safety net: wherever a cancelled task still reaches the screen, it
/// reads as a dropped connection in the user's language, not as Swift's
/// "The operation couldn't be completed. (Swift.CancellationError error 1.)".
extension CancellationError: @retroactive LocalizedError {
    public var errorDescription: String? { String(localized: "The connection was interrupted. Reconnecting…") }
}

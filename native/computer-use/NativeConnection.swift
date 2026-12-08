import Foundation
import Darwin

// 连接由读线程、回复任务和镜像管理器共享，状态与描述符操作均由锁保护。
final class NativeConnection: @unchecked Sendable {
    private let stateLock = NSLock()
    private let ioLock = NSLock()
    private let fd: Int32
    private var closed = false
    private var inputs: [String: NativeInputDispatch] = [:]

    init(_ fd: Int32) { self.fd = fd }

    var isOpen: Bool {
        stateLock.lock(); defer { stateLock.unlock() }
        return !closed
    }

    func registerInput(requestID: String, state: NativeInputDispatch) -> Bool {
        stateLock.lock(); defer { stateLock.unlock() }
        guard !closed, inputs[requestID] == nil else { state.cancel(); return false }
        inputs[requestID] = state
        return true
    }

    func cancelInput(requestID: String) {
        stateLock.lock(); let state = inputs[requestID]; stateLock.unlock()
        state?.cancel()
    }

    func completeInput(requestID: String, state: NativeInputDispatch) {
        stateLock.lock(); defer { stateLock.unlock() }
        if inputs[requestID] === state { inputs.removeValue(forKey: requestID) }
    }

    func withOpen<T>(_ body: () throws -> T) rethrows -> T? {
        ioLock.lock(); defer { ioLock.unlock() }
        stateLock.lock(); let open = !closed; stateLock.unlock()
        guard open else { return nil }
        return try body()
    }

    func send(_ data: Data) -> Bool {
        withOpen {
            data.withUnsafeBytes { bytes in
                var offset = 0
                while offset < bytes.count {
                    let count = Darwin.write(fd, bytes.baseAddress!.advanced(by: offset), bytes.count - offset)
                    if count <= 0 { return false }
                    offset += count
                }
                return true
            }
        } ?? false
    }

    func disconnect() {
        stateLock.lock()
        guard !closed else { stateLock.unlock(); return }
        closed = true
        for state in inputs.values { state.cancel() }
        inputs.removeAll()
        stateLock.unlock()
        Darwin.shutdown(fd, SHUT_RDWR)
        ioLock.lock(); defer { ioLock.unlock() }
        Darwin.close(fd)
    }
}

@discardableResult func reply(_ connection: NativeConnection, _ value: [String: Any]) -> Bool {
    var response = value
    if value["ok"] as? Bool == false, let dispatch = NativeInputDispatch.current, var error = value["error"] as? [String: Any] {
        error["inputNotDispatched"] = dispatch.inputNotDispatched
        response["error"] = error
    }
    if value["ok"] as? Bool == true, let warning = NativeInputDispatch.current?.warning, var body = value["data"] as? [String: Any] {
        body["focusGuardWarning"] = warning
        response["data"] = body
    }
    guard var data = try? JSONSerialization.data(withJSONObject: response) else { return false }
    data.append(10)
    let sent = connection.send(data)
    if !sent, let body = value["data"] as? [String: Any], let screenshot = body["screenshot"] as? String {
        try? FileManager.default.removeItem(atPath: screenshot)
    }
    return sent
}

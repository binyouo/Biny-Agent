import XCTest
@testable import Biny

@MainActor
final class PromptOptimizeTests: XCTestCase {
    private final class FakeBackend: Backend, @unchecked Sendable {
        private let lock = NSLock()
        private var _status = 200
        private var _reply: JSONValue = .object(["prompt": .string("Optimized prompt"), "model": .string("openai:gpt-4o-mini")])
        private var _lastPath: String?
        private var _lastBody: JSONValue?
        private var _delay: Duration = .zero

        var displayName: String { "fake" }
        var isEncrypted: Bool { true }
        var lastPath: String? { lock.withLock { _lastPath } }
        var lastBody: JSONValue? { lock.withLock { _lastBody } }

        func configure(status: Int = 200, reply: JSONValue, delay: Duration = .zero) {
            lock.withLock {
                _status = status
                _reply = reply
                _delay = delay
            }
        }

        func request(_ method: String, _ path: String, headers: [String: String], body: Data?) async throws -> HTTPResponse {
            let (status, reply, delay) = lock.withLock {
                _lastPath = "\(method) \(path)"
                _lastBody = body.flatMap { JSONValue.parse($0) }
                return (_status, _reply, _delay)
            }
            if delay > .zero {
                try await Task.sleep(for: delay)
            }
            return HTTPResponse(status: status, headers: [:], body: reply.encoded())
        }

        func stream(_ method: String, _ path: String, headers: [String: String], body: Data?) async throws -> (RelayResponseHead, AsyncThrowingStream<Data, Error>) {
            throw RelayError.notConnected
        }
        func socket(path: String) async throws -> any BackendSocket { throw RelayError.notConnected }
        func shutdown() async {}
    }

    private func waitUntil(_ cond: @escaping () -> Bool, timeout: Duration = .seconds(2)) async {
        let deadline = ContinuousClock.now + timeout
        while !cond() && ContinuousClock.now < deadline {
            try? await Task.sleep(for: .milliseconds(10))
        }
    }

    func testAPIOptimizePromptRequestAndResponse() async throws {
        let backend = FakeBackend()
        backend.configure(reply: .object(["prompt": .string("请检查布局并修复问题。"), "model": .string("openai:gpt-4o-mini")]))
        let api = BinyAPI(backend: backend)

        let res = try await api.optimizePrompt("检查布局", model: "openai:gpt-5", threadId: "th-42", mode: "chat")
        XCTAssertEqual(res.prompt, "请检查布局并修复问题。")
        XCTAssertEqual(res.model, "openai:gpt-4o-mini")
        XCTAssertEqual(backend.lastPath, "POST /api/prompt/optimize")
        XCTAssertEqual(backend.lastBody?["prompt"]?.string, "检查布局")
        XCTAssertEqual(backend.lastBody?["model"]?.string, "openai:gpt-5")
        XCTAssertEqual(backend.lastBody?["threadId"]?.string, "th-42")
        XCTAssertEqual(backend.lastBody?["mode"]?.string, "chat")
    }

    func testAPIOptimizePromptPropagatesError() async {
        let backend = FakeBackend()
        backend.configure(status: 400, reply: .object(["error": .string("No model configured.")]))
        let api = BinyAPI(backend: backend)

        do {
            _ = try await api.optimizePrompt("hello")
            XCTFail("expected error")
        } catch let err as APIError {
            XCTAssertEqual(err.status, 400)
            XCTAssertEqual(err.message, "No model configured.")
        } catch {
            XCTFail("unexpected error type: \(error)")
        }
    }

    private final class SentBox: @unchecked Sendable {
        private let lock = NSLock()
        private var _value = ""
        var value: String {
            get { lock.withLock { _value } }
            set { lock.withLock { _value = newValue } }
        }
    }

    func testOptimizerFlowPreservesReferencesAndSupportsUndo() async {
        let opt = PromptOptimizer()
        let ref = ComposerReferenceToken(label: "Plan", uri: "biny://thread/t9", kind: "thread")
        var draft = "check @Plan"
        var tokens = [ref]
        let sentBox = SentBox()

        opt.toggleOptimize(
            draft: draft,
            tokens: tokens,
            run: { prompt in
                sentBox.value = prompt
                return BinyAPI.PromptOptimizeResult(
                    prompt: "Please review @[Plan](biny://thread/t9) and summarize key risks.",
                    model: "openai:gpt-4o-mini"
                )
            },
            currentText: { draft },
            apply: { next, nextTokens in
                draft = next
                tokens = nextTokens
            }
        )

        await waitUntil { !opt.isOptimizing }

        XCTAssertEqual(sentBox.value, "check @[Plan](biny://thread/t9)")
        XCTAssertEqual(draft, "Please review @Plan and summarize key risks.")
        XCTAssertEqual(tokens, [ref])
        XCTAssertTrue(opt.canUndo)

        // Manual edit clears Undo.
        opt.syncDraft(draft + "!")
        XCTAssertFalse(opt.canUndo)

        // Run again and verify 1-click Undo restores exact original draft & tokens.
        draft = "check @Plan"
        tokens = [ref]
        opt.toggleOptimize(
            draft: draft,
            tokens: tokens,
            run: { _ in
                BinyAPI.PromptOptimizeResult(prompt: "Better @[Plan](biny://thread/t9)", model: nil)
            },
            currentText: { draft },
            apply: { next, nextTokens in
                draft = next
                tokens = nextTokens
            }
        )
        await waitUntil { !opt.isOptimizing }
        XCTAssertTrue(opt.canUndo)

        let restored = opt.popUndo()
        XCTAssertEqual(restored?.text, "check @Plan")
        XCTAssertEqual(restored?.tokens, [ref])
        XCTAssertFalse(opt.canUndo)
    }

    func testOptimizerSecondTapCancelsAndErrorPreservesDraft() async {
        let opt = PromptOptimizer()
        var draft = "keep my words"

        opt.toggleOptimize(
            draft: draft,
            run: { _ in
                try await Task.sleep(for: .seconds(5))
                return BinyAPI.PromptOptimizeResult(prompt: "too late", model: nil)
            },
            currentText: { draft },
            apply: { next, _ in draft = next }
        )
        XCTAssertTrue(opt.isOptimizing)

        // Second tap cancels cleanly.
        opt.toggleOptimize(
            draft: draft,
            run: { _ in BinyAPI.PromptOptimizeResult(prompt: "unused", model: nil) },
            currentText: { draft },
            apply: { next, _ in draft = next }
        )
        XCTAssertFalse(opt.isOptimizing)
        XCTAssertEqual(draft, "keep my words")
        XCTAssertNil(opt.errorMessage)

        // Failure surfaces error without corrupting draft.
        opt.toggleOptimize(
            draft: draft,
            run: { _ in throw APIError(status: 500, message: "Backend failed") },
            currentText: { draft },
            apply: { next, _ in draft = next }
        )
        await waitUntil { !opt.isOptimizing }
        XCTAssertEqual(draft, "keep my words")
        XCTAssertEqual(opt.errorMessage, "Backend failed")
        XCTAssertFalse(opt.canUndo)
    }
}

import Foundation
import CoreGraphics

struct ActionStep {
    let pid: Int?
    let windowID: Int?
    let owner: String
    let point: CGPoint?
    let endPoint: CGPoint?
    let action: ActionCursor.Action
    let symbol: String?
    let label: String
    let highlight: CGRect?
    let visible: Bool
}

protocol ActionFeedback {
    func willPerform(_ step: ActionStep) async
    func didPerform(_ step: ActionStep, dispatched: Bool) async
}

struct ActionExecutor {
    let feedback: ActionFeedback

    func perform<T>(_ step: ActionStep, _ body: () async throws -> T) async throws -> T {
        await feedback.willPerform(step)
        let dispatched = { NativeInputDispatch.current.map { !$0.inputNotDispatched } }
        do {
            let value = try await body()
            await feedback.didPerform(step, dispatched: dispatched() ?? true)
            return value
        } catch {
            await feedback.didPerform(step, dispatched: dispatched() ?? false)
            throw error
        }
    }
}

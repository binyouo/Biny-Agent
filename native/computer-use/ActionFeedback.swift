import Foundation
import CoreGraphics

// MARK: - 动作执行与反馈时序
//
// 执行层只负责把输入送到目标进程（AX 语义动作或按 PID 投递的窗口局部事件），
// 不直接操作指针覆盖层；可视反馈通过 ActionFeedback 回调联动：
// willPerform（指针移到落点）→ 执行 → didPerform（波纹、标签、镜像同步）。

/// 一次动作的反馈描述。坐标均为 CG 全局坐标（主屏左上为原点）。
struct ActionStep {
    let pid: Int?
    let windowID: Int?
    let owner: String
    /// nil 表示沿用上一次落点（键盘类动作没有自己的坐标）。
    let point: CGPoint?
    /// 拖动的终点；动作完成后指针移到这里。
    let endPoint: CGPoint?
    let action: ActionCursor.Action
    let symbol: String?
    let label: String
    /// 目标控件外框，输入或按控件操作时高亮。
    let highlight: CGRect?
    /// 调用方要求本次不显示指示器（show_cursor=false）。
    let visible: Bool
}

protocol ActionFeedback {
    /// 返回时指针已移到落点；实现须给等待设上限，不能拖慢输入。
    func willPerform(_ step: ActionStep) async
    func didPerform(_ step: ActionStep, dispatched: Bool) async
}

struct ActionExecutor {
    let feedback: ActionFeedback

    func perform<T>(_ step: ActionStep, _ body: () async throws -> T) async throws -> T {
        await feedback.willPerform(step)
        // 以实际派发记录为准：明确未执行（含 AX 不支持）不播放落点反馈，已开始的输入即使随后报错也标出落点。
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

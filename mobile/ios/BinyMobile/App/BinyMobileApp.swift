import AppIntents
import SwiftUI

@main
struct BinyMobileApp: App {
    @State private var app: AppModel

    init() {
        let app = AppModel()
        _app = State(initialValue: app)
        // 快捷指令在同一个进程里运行，直接用这一份。
        AppDependencyManager.shared.add(dependency: app)
    }

    var body: some Scene {
        WindowGroup {
            RootView()
                .environment(app)
        }
    }
}
